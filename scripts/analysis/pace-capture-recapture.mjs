#!/usr/bin/env node
/**
 * Pace of first English translations, 1980–2025: the #787 enumeration (E) corrected by the random samples (S).
 *
 * PRIOR ART: scripts/analysis/gap-validation-counts.mjs — the Latin sample-only pace (strata weights, 1/k work
 * unit, window frame) whose sample rows this reuses as S; translation-share-two-instrument.mjs (#783) — a
 * two-INSTRUMENT capture–recapture over one sample, not an enumeration against a sample, so it does not fit.
 *
 * Inputs (eval-data/pace-enumeration-787.jsonl = one row per enumeration entry with its final verdict, and
 * eval-data/pace-enumeration-787-recapture.json = each sample recent, its weight, and whether E holds it).
 *
 * Two estimators per stratum, each over the same 46 years:
 *   difference  N̂ = |E| + Σ w(sample recents NOT in E)   (exact count of E, sample estimate of the rest;
 *               needs no independence between E and S, only that S is a probability sample of the frame)
 *   Lincoln–Petersen  N̂ = |E| / ĉ, ĉ = Σ w(in E) / Σ w   (assumes a sample work is as likely to be in E as any;
 *               it is not: the lists hold famous works, the samples mostly obscure ones — reported as a check)
 * Intervals: bootstrap over the sample units of each stratum (B = 5000); E is held fixed (its error is the
 * verdict error, measured separately by the Opus re-read).
 *
 * Usage: node scripts/analysis/pace-capture-recapture.mjs [--json out.json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRng } from '../eval/lib/paired-stats.mjs';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const EVAL = path.join(__dir, 'eval-data');
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const rdl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const E = rdl(arg("enum", path.join(EVAL, "pace-enumeration-787.jsonl")));
const R = JSON.parse(fs.readFileSync(path.join(EVAL, 'pace-enumeration-787-recapture.json'), 'utf8'));
const YEARS = 46, B = 5000;

// Strata: frame, sample size and the untranslated works the rate has to work through.
// Latin: the 1480–1620 window (gap-validation-counts.json, paper variant, work units).
// Vernaculars: #783 frames and well-posed n; untranslated = frame − capture-adjusted N works (an upper bound on
// works composed in the language and not in English: the frame also holds vernacular editions of other works).
// Chinese: the whole Zongmu (#784), 10,254 entries, n = 995 well-posed; untranslated = 10,254 − 286.
const STRATA = R.strata;

// counted events in E: one per WORK (rows of one work share a work_key); year = earliest counted row
function eventsOf(stratum) {
  const m = new Map();
  for (const r of E) if (r.stratum === stratum && r.counted) {
    const prev = m.get(r.work_key);
    if (!prev || r.year < prev.year) m.set(r.work_key, { work_key: r.work_key, year: r.year, lang: r.lang, comp_year: r.comp_year });
  }
  return [...m.values()];
}

// a sample recent is covered by E only when E's own verdict counted the row it matches; a listed row that E
// rejected (e.g. Huainanzi E0100: Opus took Morgan 1934 as prior, the #784 sample did not) is not coverage
const countedIds = new Set(E.filter((r) => r.counted).map((r) => r.id));
const covered = (u) => u.in_E && (!u.E_row || countedIds.has(u.E_row));

const rnd = makeRng(787);   // the shared seeded generator (a double-arithmetic LCG cycles: #5373)

function stratumEstimate(name) {
  const st = STRATA[name];
  const subs = st.substrata;   // [{ name, pool, n, units: [{key, unit, in_E, year}] }]
  const ev = eventsOf(name);
  const nE = ev.length;
  const calc = (draw) => {
    let notE = 0, inE = 0;
    for (const s of subs) {
      const w = s.pool / s.n;
      for (const u of draw(s)) { if (covered(u)) inE += w * u.unit; else notE += w * u.unit; }
    }
    const tot = inE + notE;
    return { diff: nE + notE, cov: tot ? inE / tot : null, lp: inE ? nE / (inE / tot) : null, sample: tot, notE };
  };
  const point = calc((s) => s.units);
  // bootstrap: resample n units per substratum; positives are the listed units, the rest contribute 0
  const reps = [];
  for (let b = 0; b < B; b++) reps.push(calc((s) => {
    const out = [];
    for (let i = 0; i < s.n; i++) { const j = Math.floor(rnd() * s.n); if (j < s.units.length) out.push(s.units[j]); }
    return out;
  }));
  const ci = (f) => { const v = reps.map(f).filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b);
    return v.length ? [v[Math.floor(0.025 * v.length)], v[Math.floor(0.975 * v.length) - 1]] : [null, null]; };
  const perYear = point.diff / YEARS, perYearCI = ci((x) => x.diff / YEARS);
  const ytf = st.untranslated / perYear, ytfCI = ci((x) => st.untranslated / (x.diff / YEARS));
  const byDecade = {};
  for (const e of ev) { const d = Math.floor(e.year / 10) * 10; byDecade[d] = (byDecade[d] || 0) + 1; }
  for (const s of subs) for (const u of s.units) if (!covered(u)) { const d = Math.floor(u.year / 10) * 10; byDecade[d] = (byDecade[d] || 0) + (s.pool / s.n) * u.unit; }
  return {
    stratum: name, E_events: nE, sample_events: point.sample, sample_not_in_E: point.notE,
    sample_recents: subs.reduce((a, s) => a + s.units.length, 0), sample_recents_in_E: subs.reduce((a, s) => a + s.units.filter(covered).length, 0),
    coverage: point.cov, coverage_ci: ci((x) => x.cov),
    total_diff: point.diff, total_diff_ci: ci((x) => x.diff),
    total_lp: point.lp, total_lp_ci: ci((x) => x.lp),
    per_year: perYear, per_year_ci: perYearCI,
    sample_only_per_year: point.sample / YEARS, sample_only_per_year_ci: ci((x) => x.sample / YEARS),
    untranslated: st.untranslated, years_to_finish: ytf, years_to_finish_ci: ytfCI,
    by_decade: byDecade,
    E_by_lang: ev.reduce((a, e) => { a[e.lang] = (a[e.lang] || 0) + 1; return a; }, {}),
    E_ming_early_qing: ev.filter((e) => e.lang === 'zh' && e.comp_year >= 1368 && e.comp_year <= 1700).length,
    E_by_decade: ev.reduce((a, e) => { const d = Math.floor(e.year / 10) * 10; a[d] = (a[d] || 0) + 1; return a; }, {}),
  };
}

// accelerating-rate SCENARIO (labelled as such): the per-year rate grows g a year from the 1980–2025 mean;
// years until the cumulative count reaches the untranslated stock. Closed form for geometric growth.
const yearsAccel = (stock, rate, g) => Math.log(1 + (stock * g) / rate) / Math.log(1 + g);

const out = { generated: new Date().toISOString().slice(0, 10), years: YEARS, strata: {} };
for (const name of Object.keys(STRATA)) out.strata[name] = stratumEstimate(name);
const f0 = (x) => x == null ? '—' : Math.round(x).toLocaleString('en-US');
const f1 = (x) => x == null ? '—' : x.toFixed(1);
const pct = (x) => x == null ? '—' : (100 * x).toFixed(1) + '%';
console.log('| stratum | E works | sample recents (in E) | coverage of E | sample-only /yr | E+rest /yr [95%] | LP total | untranslated | years to finish [95%] | scenario +3%/yr |');
console.log('|---|---|---|---|---|---|---|---|---|---|');
for (const s of Object.values(out.strata)) {
  s.scenario_years_g3 = yearsAccel(s.untranslated, s.per_year, 0.03);
  s.scenario_years_g5 = yearsAccel(s.untranslated, s.per_year, 0.05);
  console.log(`| ${s.stratum} | ${s.E_events} | ${s.sample_recents} (${s.sample_recents_in_E}) | ${pct(s.coverage)} [${pct(s.coverage_ci[0])}–${pct(s.coverage_ci[1])}] | ${f1(s.sample_only_per_year)} [${f1(s.sample_only_per_year_ci[0])}–${f1(s.sample_only_per_year_ci[1])}] | ${f1(s.per_year)} [${f1(s.per_year_ci[0])}–${f1(s.per_year_ci[1])}] | ${f0(s.total_lp)} | ${f0(s.untranslated)} | ${f0(s.years_to_finish)} [${f0(s.years_to_finish_ci[0])}–${f0(s.years_to_finish_ci[1])}] | ${f0(s.scenario_years_g3)} |`);
}
for (const s of Object.values(out.strata)) console.log(`${s.stratum} by decade (E exact + sample rest):`, Object.entries(s.by_decade).map(([d, v]) => `${d}s ${f0(v)}`).join(' · '), '| E alone:', JSON.stringify(s.E_by_decade), '| E by lang:', JSON.stringify(s.E_by_lang), s.stratum === 'chinese' ? `| E composed 1368–1700: ${s.E_ming_early_qing}` : '');
if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify(out, null, 1));
