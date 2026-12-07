#!/usr/bin/env node
// PRIOR ART: scripts/eval/paired-fifths-check.mjs pageVerdict (what makes a page serious and fix in the method, v3)
// and scripts/lib/production-pairs.mjs armVerdict (one arm's verdict on its own layer) define the outcome; this applies
// them per page and arm and adds the paired statistics. scripts/eval/capacity-1380/summary.mjs scores a bench panel
// with a typed reference (CER), not a judged production pair. scripts/lib/paired-stats.mjs is not used: the only test
// needed is an exact two-sided sign test on discordant pages, a few lines.
/**
 * score (v3 #1514 Part A): per task (OCR / translation) and per cell, flash-low (served) vs Gemini 4 Hydrogen Low on
 * the same pages, from judge.mjs's items and verdicts.
 *
 *   node scripts/eval/hydrogen-pf-1514/score.mjs --dir=DIR [--json=FILE]
 *
 * A page's outcome on a task's layer (transcription for OCR, English for translation), as the paired-fifths check counts
 * it (v3, #656): SERIOUS = a sure critical defect in the layer, or a material break defect in the layer naming the page
 * (carry_over, duplicated, wrong_leaf, dropped); FIX = for the transcription, fidelity <= 2; for both, a wrong leaf
 * (a wrong_leaf break defect or an I1 defect). USABLE = neither. The judge's own accept / en_accept is reported beside it.
 * Each page is compared only with itself: the live arm's verdict is the live item's entry for that page.
 */
import fs from 'node:fs';
import path from 'node:path';
import { caught } from '../callshape-8478/run.mjs';

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const LAYER = { ocr: 'transcription', translation: 'english' };
const KIND = new Set(['carry_over', 'duplicated', 'wrong_leaf', 'dropped']);
export const INVENTED = new Set(['O1', 'O2', 'T7', 'T10']);

/** Wilson 95% interval of k/n, as [lo, hi] fractions. */
export function wilson(k, n, z = 1.96) {
  if (!n) return [null, null];
  const p = k / n, d = 1 + (z * z) / n, c = (p + (z * z) / (2 * n)) / d, h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}
/** Exact two-sided sign test on b vs c discordant pairs. */
export function signTest(b, c) {
  const n = b + c; if (!n) return 1;
  const k = Math.min(b, c);
  let lc = 0; const logC = (n, k) => { let s = 0; for (let i = 1; i <= k; i++) s += Math.log(n - k + i) - Math.log(i); return s; };
  for (let i = 0; i <= k; i++) lc += Math.exp(logC(n, i) - n * Math.log(2));
  return Math.min(1, 2 * lc);
}

/** One page's outcome on a layer: { usable, serious, fix, accept, fidelity, defects } from a P5 verdict. tag: p01 | p02. */
export function pageOutcome(verdict, tag, task) {
  const layer = LAYER[task];
  const byTag = Object.fromEntries((verdict.pages ?? []).map((p) => [p.page, p]));
  const e = byTag[tag] ?? verdict.pages?.[tag === 'p01' ? 0 : 1];
  if (!e) return null;
  const ds = (e.defects ?? []).filter((d) => (d.layer ?? 'transcription') === layer);
  const sureCrit = ds.filter((d) => d.severity === 'critical' && d.sure === true);
  const brk = (verdict.breaks?.[0]?.defects ?? []).filter((d) => d.material === true && KIND.has(d.kind) && d.layer === layer && d.page === (tag === 'p01' ? 'A' : 'B'));
  const wrongLeaf = (verdict.breaks?.[0]?.defects ?? []).some((d) => d.kind === 'wrong_leaf' && d.material === true && d.page === (tag === 'p01' ? 'A' : 'B')) || (e.defects ?? []).some((d) => d.class === 'I1');
  const f = Number(e.fidelity);
  const serious = sureCrit.length > 0 || brk.length > 0 || wrongLeaf;
  const fix = wrongLeaf || (task === 'ocr' && f <= 2);
  return { usable: !serious && !fix, serious, fix, accept: task === 'ocr' ? e.accept : e.en_accept, fidelity: f, defects: ds, breaks: brk };
}

function score(dir) {
  const rows = (f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const items = rows('items.jsonl');
  const V = new Map(); for (const r of rows('verdicts.jsonl')) if (r.verdict) V.set(r.id, r);
  const liveOf = new Map(items.filter((x) => x.arm === 'live').map((x) => [`${x.book_id}:${x.first}`, x]));
  const pages = [];
  for (const it of items.filter((x) => x.arm === 'ocr' || x.arm === 'tr')) {
    const task = it.arm === 'ocr' ? 'ocr' : 'translation';
    const lv = liveOf.get(`${it.book_id}:${it.first}`), L = lv && V.get(lv.id), H = V.get(it.id);
    if (!L || !H) continue;
    for (const n of Object.keys(it.swaps).map(Number)) {
      const tag = n === it.first ? 'p01' : 'p02', i = tag === 'p01' ? 0 : 1;
      const l = pageOutcome(L.verdict, tag, task), h = pageOutcome(H.verdict, tag, task);
      if (!l || !h) continue;
      const w = (r) => r.words?.[i]?.[task === 'ocr' ? 'ocr' : 'tr'] ?? 0;
      pages.push({ task, cell: it.cell, lang: it.lang, book_id: it.book_id, page: n, live: { ...l, words: w(L) }, hyd: { ...h, words: w(H) } });
    }
  }
  const summarise = (ps) => {
    const n = ps.length, kl = ps.filter((p) => p.live.usable).length, kh = ps.filter((p) => p.hyd.usable).length;
    const b = ps.filter((p) => p.live.usable && !p.hyd.usable).length, c = ps.filter((p) => !p.live.usable && p.hyd.usable).length;
    const arm = (k) => {
      const words = ps.reduce((a, p) => a + p[k].words, 0), ds = ps.flatMap((p) => p[k].defects);
      const per1k = (x) => (words ? Math.round((1e4 * x) / words * 1000) / 1e4 : null);
      const bySev = { critical_sure: ds.filter((d) => d.severity === 'critical' && d.sure).length, critical_unsure: ds.filter((d) => d.severity === 'critical' && !d.sure).length, major: ds.filter((d) => d.severity === 'major').length, minor: ds.filter((d) => d.severity === 'minor').length };
      const byClass = {}; for (const d of ds) if (d.class && d.severity !== 'minor') byClass[d.class] = (byClass[d.class] ?? 0) + 1;
      const inv = ds.filter((d) => INVENTED.has(d.class) && d.severity !== 'minor');
      return {
        usable: ps.filter((p) => p[k].usable).length, accept: ps.filter((p) => p[k].accept === true).length, fix: ps.filter((p) => p[k].fix).length,
        mean_fidelity: k && ps.length ? Math.round((100 * ps.reduce((a, p) => a + (p[k].fidelity || 0), 0)) / ps.length) / 100 : null,
        words, defects_per_1k: Object.fromEntries(Object.entries(bySev).map(([s, x]) => [s, per1k(x)])), defects: bySev,
        major_up_by_class_per_1k: Object.fromEntries(Object.entries(byClass).sort((a, b) => b[1] - a[1]).map(([c, x]) => [c, per1k(x)])),
        invented: { pages: ps.filter((p) => p[k].defects.some((d) => INVENTED.has(d.class) && d.severity !== 'minor')).length, defects: inv.length, per_1k: per1k(inv.length) },
        breaks: ps.reduce((a, p) => a + p[k].breaks.length, 0),
      };
    };
    return { n, books: new Set(ps.map((p) => p.book_id)).size, live: { k: kl, ci: wilson(kl, n), ...arm('live') }, hydrogen: { k: kh, ci: wilson(kh, n), ...arm('hyd') },
      discordant: { live_only: b, hydrogen_only: c, p: signTest(b, c) } };
  };
  const out = { tasks: {} };
  for (const task of ['ocr', 'translation']) {
    const ps = pages.filter((p) => p.task === task);
    out.tasks[task] = { all: summarise(ps), cells: {} };
    for (const c of [...new Set(ps.map((p) => p.cell))].sort()) out.tasks[task].cells[c] = summarise(ps.filter((p) => p.cell === c));
  }
  // Controls: caught as the check counts them (v3: a sure critical, or the break kinds).
  const ctl = items.filter((x) => x.arm === 'control').map((x) => {
    const v = V.get(x.id)?.verdict; if (!v) return { kind: x.plant.kind, caught: null };
    const byTag = Object.fromEntries(v.pages.map((p, i) => [p.page ?? `p0${i + 1}`, p]));
    return { kind: x.plant.kind, caught: caught({ kind: x.plant.kind, page: 'p02', break: 'p01/p02' }, byTag, [{ break: 'p01/p02', verdict: v.breaks[0] }], { rubric: true }) };
  });
  out.controls = Object.fromEntries(['carry_over', 'wrong_leaf'].map((k) => [k, { caught: ctl.filter((c) => c.kind === k && c.caught).length, n: ctl.filter((c) => c.kind === k && c.caught != null).length }]));
  // Repeats: the same live pair judged twice; agreement on each page's usable, both layers.
  const rep = { pages: 0, agree: 0 };
  for (const x of items.filter((i) => i.arm === 'repeat')) {
    const a = V.get(x.repeat_of)?.verdict, b = V.get(x.id)?.verdict; if (!a || !b) continue;
    for (const tag of ['p01', 'p02']) for (const task of ['ocr', 'translation']) { const u = pageOutcome(a, tag, task), v = pageOutcome(b, tag, task); if (!u || !v) continue; rep.pages++; if (u.usable === v.usable) rep.agree++; }
  }
  out.repeats = rep;
  out.judged = { items: items.length, with_verdict: items.filter((x) => V.has(x.id)).length };
  return out;
}

const pct = (x) => (x == null ? '–' : `${Math.round(100 * x)}%`);
export function markdown(r) {
  const L = [];
  for (const task of ['ocr', 'translation']) {
    const t = r.tasks[task];
    L.push(`**${task === 'ocr' ? 'Transcription (OCR)' : 'English (translation)'}**`, '', '| cell | pages (books) | flash-low usable | Hydrogen usable | flash-low only / Hydrogen only, p | sure criticals per 1,000 words (flash / Hydrogen) | invented, pages (flash / Hydrogen) |', '|---|---|---|---|---|---|---|');
    const line = (name, s) => `| ${name} | ${s.n} (${s.books}) | ${s.live.k}/${s.n} (${pct(s.live.k / s.n)}; ${pct(s.live.ci[0])}–${pct(s.live.ci[1])}) | ${s.hydrogen.k}/${s.n} (${pct(s.hydrogen.k / s.n)}; ${pct(s.hydrogen.ci[0])}–${pct(s.hydrogen.ci[1])}) | ${s.discordant.live_only} / ${s.discordant.hydrogen_only}, p = ${s.discordant.p.toFixed(2)} | ${s.live.defects_per_1k.critical_sure} / ${s.hydrogen.defects_per_1k.critical_sure} | ${s.live.invented.pages} / ${s.hydrogen.invented.pages} |`;
    for (const [c, s] of Object.entries(t.cells)) L.push(line(c, s));
    L.push(line('**all**', t.all), '');
  }
  L.push(`Controls: carry-over caught ${r.controls.carry_over.caught}/${r.controls.carry_over.n}, wrong leaf ${r.controls.wrong_leaf.caught}/${r.controls.wrong_leaf.n}. Repeats: ${r.repeats.agree}/${r.repeats.pages} page outcomes the same on a second reading. Judged ${r.judged.with_verdict}/${r.judged.items} items.`);
  return L.join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const r = score(path.resolve(arg('dir', '.')));
  if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify(r, null, 1) + '\n');
  console.log(markdown(r));
}
