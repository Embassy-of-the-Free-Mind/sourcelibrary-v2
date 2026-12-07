#!/usr/bin/env node
/**
 * Translation share per language from TWO instruments on every work plus an Opus check of every positive and dispute
 * (#783, child of #782).
 *
 * PRIOR ART: scripts/analysis/translation-share-estimate.mjs — the #7751 estimator: Gemini on all works, Sonnet on a
 * subset, a Sonnet tiebreak on disputes, a pooled Rogan–Gladen correction, origin tags read by hand from a separate
 * origin-tags.json. It does not fit because here both reads cover every work, the final verdict and the origin tag come
 * from the Opus --verify read (gap-validation-cli-adjudicate.mjs --verify), and sensitivity is estimated by two-instrument
 * capture–recapture rather than against a third read on a subset. Its Wilson interval and binary rule are reused.
 *
 * Per work: Gemini (agy) and Sonnet both read it. Both "not found" (and neither a container) = not found. Otherwise the
 * Opus verify row decides the verdict and carries origin N/V/E/X and the first English translation's year and source.
 * Binary rule as before: translated vs not found; uncertain and container are not well-posed.
 *
 * Reads:  scripts/output/translation-share/<lang>-{frame.json,agy-verdicts.jsonl,sonnet-verdicts.jsonl,opus-verify.jsonl}
 * Writes: scripts/output/translation-share/two-instrument-783.json (every table) and
 *         scripts/analysis/eval-data/translation-share-positives-783.jsonl (one row per confirmed positive)
 * Usage:  node scripts/analysis/translation-share-two-instrument.mjs [--langs german,french,italian,spanish,dutch]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(__dir, '../../scripts/output/translation-share');
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const LANGS = String(arg('langs', 'german,french,italian,spanish,dutch')).split(',');
const POSITIVES = arg('positives', path.join(__dir, 'eval-data/translation-share-positives-783.jsonl'));
// works with a USTC edition, and of them the newspaper issues (every edition sn-less), counted from each work-graph frame
const FRAMES = { german: [221931, 69646], french: [124168, 17599], italian: [68819, 1], spanish: [59582, 5], dutch: [74378, 20958] };

const readV = (p) => !fs.existsSync(p) ? new Map() : new Map(fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  .filter((r) => r.translation_verdict && r.translation_verdict !== 'FAIL').map((r) => [r.key, r]));
const tri = (v) => !v ? null : v.relationship === 'container' ? 'unsure' : v.translation_verdict === 'translated' ? 'translated' : v.translation_verdict === 'untranslated' ? 'not_found' : 'unsure';
const wilson = (k, n, z = 1.96) => { if (!n) return null; const p = k / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return { k, n, p, lo: Math.max(0, c - h), hi: Math.min(1, c + h) }; };
let seed = 783; const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const resample = (xs) => xs.map(() => xs[(rnd() * xs.length) | 0]);
const q = (xs, p) => { const s = xs.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const B = 4000;
const issueSub = (L) => { const p = path.join(DIR, `${L}-issue-subsample.json`); return fs.existsSync(p); };

// Chapman two-sample estimate of the positives in the sample: n1 found by Gemini, n2 by Sonnet, m by both.
const chapman = (n1, n2, m) => (n1 + 1) * (n2 + 1) / (m + 1) - 1;
const capture = (rows, sel) => {
  const P = rows.filter((r) => r.final === 'translated' && sel(r));
  const n1 = P.filter((r) => r.gemini === 'translated').length, n2 = P.filter((r) => r.sonnet === 'translated').length;
  const m = P.filter((r) => r.gemini === 'translated' && r.sonnet === 'translated').length;
  const Nhat = chapman(n1, n2, m);
  return { observed: P.length, gemini: n1, sonnet: n2, both: m, Nhat, sens_gemini: Nhat ? n1 / Nhat : null, sens_sonnet: Nhat ? n2 / Nhat : null, sens_union: Nhat ? P.length / Nhat : null };
};

function lang(L) {
  const f = (s) => path.join(DIR, `${L}-${s}`);
  const frame = JSON.parse(fs.readFileSync(f('frame.json'), 'utf8'));
  const G = readV(f('agy-verdicts.jsonl')), S = readV(f('sonnet-verdicts.jsonl')), O = readV(f('opus-verify.jsonl'));
  const rows = [], missing = { gemini: 0, sonnet: 0, opus: 0 };
  for (const w of frame.works) {
    const g = G.get(w.key), s = S.get(w.key);
    // newspaper issues get the Sonnet read only on a seeded subsample (inbox note 2026-11-23: 0 of 24 German positives were issues)
    if (!g) { missing.gemini++; continue; } if (!s && !(w.periodical_issue && issueSub(L))) { missing.sonnet++; continue; }
    const needsOpus = tri(g) !== 'not_found' || (s && tri(s) !== 'not_found');
    const o = O.get(w.key);
    if (needsOpus && !o) { missing.opus++; continue; }
    let final = needsOpus ? tri(o) : 'not_found';
    const origin = final === 'translated' ? (o.origin || null) : null;
    if (final === 'translated' && origin === 'X') final = 'not_found'; // X: the evidence does not hold
    rows.push({ key: w.key, lang: L, work: w.work, author: w.author, title: w.title, print_year: w.print_year, n_editions: w.n_editions,
      periodical_issue: !!w.periodical_issue, ext: w.ext, sl: w.sl, gemini: tri(g), sonnet: s ? tri(s) : null, opus: o ? tri(o) : null, final, origin,
      o });
  }
  // one rule per newspaper title (inbox note 2026-11-23 14:11Z): if a verified issue of a title is translated (e.g. the
  // Gazette de Londres, a French version of the London Gazette, origin E), every sampled issue of that title takes its tag
  const titleKey = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z ]+/g, ' ')
    .split(/\s+/).filter((x) => x.length > 2 && !/^[ivxlcdm]+$/.test(x) && !['num', 'nro', 'anno'].includes(x)).slice(0, 4).join(' ');
  const byTitle = new Map();
  for (const r of rows) if (r.periodical_issue && r.final === 'translated' && r.origin) byTitle.set(titleKey(r.title), r);
  let propagated = 0;
  for (const r of rows) { const t = r.periodical_issue && byTitle.get(titleKey(r.title));
    if (t && r.final !== 'translated') { r.final = 'translated'; r.origin = t.origin; r.o = { ...t.o, propagated_from: t.key }; propagated++; } }
  // translation type of each confirmed positive (--type read)
  const T = readV(f('opus-type.jsonl'));
  for (const r of rows) if (r.final === 'translated') r.type = T.get(r.o.propagated_from || r.key) || null;
  const [POOL, ISSUES] = FRAMES[L];
  const wp = rows.filter((r) => r.final !== 'unsure'), wpx = wp.filter((r) => !r.periodical_issue);
  const is = { N: (r) => r.origin === 'N', NV: (r) => r.origin === 'N' || r.origin === 'V', any: (r) => !!r.origin && r.origin !== 'X' };
  const share = (set, sel) => wilson(set.filter((r) => r.final === 'translated' && sel(r)).length, set.length);
  const out = { lang: L, pool: POOL, pool_excl_issues: POOL - ISSUES, n_drawn: frame.works.length, n_complete: rows.length, missing,
    well_posed: wp.length, unsure: rows.length - wp.length, issues_in_sample: rows.filter((r) => r.periodical_issue).length,
    positives_untagged: wp.filter((r) => r.final === 'translated' && !r.origin).map((r) => r.key),
    origins: Object.fromEntries(['N', 'V', 'E'].map((t) => [t, wp.filter((r) => r.final === 'translated' && r.origin === t).length])),
    x_rejected: rows.filter((r) => r.o && r.o.origin === 'X').length,
    positive_issues: wp.filter((r) => r.final === 'translated' && r.periodical_issue).length, issues_propagated_by_title: propagated };
  // types among confirmed positives
  const P = wp.filter((r) => r.final === 'translated');
  const cnt = (xs, f) => xs.reduce((m, x) => { const k = f(x) ?? 'untyped'; m[k] = (m[k] || 0) + 1; return m; }, {});
  out.types = { positives: P.length, typed: P.filter((r) => r.type).length, type_reader_dissent: P.filter((r) => r.type?.translation_verdict === 'untranslated').map((r) => r.key),
    fullest: cnt(P, (r) => r.type?.translation_type), scholarly_modern: P.filter((r) => r.type?.translation_type === 'complete_modern' && r.type?.scholarly === true).length,
    earliest_contemporary: cnt(P, (r) => r.type ? String(!!r.type.earliest_contemporary) : null),
    N_fullest: cnt(P.filter((r) => r.origin === 'N'), (r) => r.type?.translation_type), N_earliest_contemporary: cnt(P.filter((r) => r.origin === 'N'), (r) => r.type ? String(!!r.type.earliest_contemporary) : null) };
  // recall test: a seeded 100 both-negative non-issue works re-searched on an enriched card; a find counts if the Opus verify confirms it
  const rin = f('recall-in.json');
  if (fs.existsSync(rin)) {
    // The recall read is agy (recall-agy-verdicts.jsonl); French also has a Sonnet recall read (recall-verdicts.jsonl).
    // A work counts as read if either read it, and as flagged if either flagged it.
    const R = JSON.parse(fs.readFileSync(rin, 'utf8')), RO = readV(f('recall-verify.jsonl'));
    const RS = readV(f('recall-verdicts.jsonl')), RV = readV(f('recall-agy-verdicts.jsonl'));
    for (const [k, v] of RS) if (!RV.has(k) || tri(v) !== 'not_found') RV.set(k, v);
    const read = R.works.filter((w) => RV.has(w.key));
    const found = read.filter((w) => tri(RV.get(w.key)) !== 'not_found' && RO.get(w.key) && tri(RO.get(w.key)) === 'translated' && RO.get(w.key).origin && RO.get(w.key).origin !== 'X');
    const fN = found.filter((w) => RO.get(w.key).origin === 'N');
    const rAny = wilson(found.length, read.length), rN = wilson(fN.length, read.length);
    const bn = R.both_negative_non_issue, n = wp.length;
    const k = (sel) => wp.filter((r) => r.final === 'translated' && sel(r)).length;
    const corr = (kk, rr) => rr && { p: (kk + rr.p * bn) / n, lo: (kk + rr.lo * bn) / n, hi: (kk + rr.hi * bn) / n };
    out.recall = { drawn: R.works.length, read: read.length, recall_flagged: read.filter((w) => tri(RV.get(w.key)) !== 'not_found').length,
      unverified: read.filter((w) => tri(RV.get(w.key)) !== 'not_found' && !RO.get(w.key)).length, found_any: found.length, found_N: fN.length,
      found: found.map((w) => ({ key: w.key, title: w.title, origin: RO.get(w.key).origin, first_english_year: RO.get(w.key).first_english_year, first_english: RO.get(w.key).first_english, source: RO.get(w.key).first_english_source })),
      rate_any: rAny, rate_N: rN, both_negative_non_issue: bn, corrected_any: corr(k(is.any), rAny), corrected_N: corr(k(is.N), rN) };
  }
  for (const [k, sel] of Object.entries(is)) out[k] = { all: share(wp, sel), excl_issues: share(wpx, sel) };
  // by century of first print
  out.by_century = {};
  for (const r of wp) { const c = r.print_year >= 1700 ? '1700' : `${Math.floor(r.print_year / 100)}00s`; (out.by_century[c] ??= []).push(r); }
  for (const [c, rs] of Object.entries(out.by_century)) out.by_century[c] = { n: rs.length, N: share(rs, is.N), NV: share(rs, is.NV), any: share(rs, is.any) };
  // instruments against the verified truth
  const neg = wp.filter((r) => r.final === 'not_found');
  out.instruments = {
    agreement: rows.filter((r) => r.gemini === r.sonnet).length, n: rows.length,
    gemini_false_pos: neg.filter((r) => r.gemini === 'translated').length, sonnet_false_pos: neg.filter((r) => r.sonnet === 'translated').length, negatives: neg.length,
    capture_any: capture(wp, is.any), capture_N: capture(wp, is.N), capture_NV: capture(wp, is.NV) };
  // capture-recapture adjusted shares, stratified: newspaper issues vs the rest, each weighted to its share of the frame;
  // in a stratum where Sonnet read only a subsample, its capture ratio (Nhat/observed) scales the positives Gemini found
  out.adjusted = {};
  const strat = (rs, sel) => { const c = capture(rs.filter((r) => r.sonnet), sel), obs = rs.filter((r) => r.final === 'translated' && sel(r)).length;
    return rs.length ? obs * (c.observed ? c.Nhat / c.observed : 1) / rs.length : 0; };
  const wIss = ISSUES / POOL, wpi = wp.filter((r) => r.periodical_issue);
  const adj = (x, xi, sel) => (1 - wIss) * strat(x, sel) + wIss * strat(xi, sel);
  out.issue_stratum = { n: wpi.length, sonnet_read: wpi.filter((r) => r.sonnet).length, positives: wpi.filter((r) => r.final === 'translated').length };
  for (const [k, sel] of Object.entries(is)) {
    const d = [], de = [];
    for (let b = 0; b < B; b++) { const x = resample(wpx), xi = resample(wpi); d.push(adj(x, xi, sel)); de.push(strat(x, sel)); }
    out.adjusted[k] = { p: adj(wpx, wpi, sel), lo: q(d, 0.025), hi: q(d, 0.975) };
    out.adjusted[`${k}_excl_issues`] = { p: strat(wpx, sel), lo: q(de, 0.025), hi: q(de, 0.975) };
  }
  return { out, rows, wp };
}

const res = Object.fromEntries(LANGS.map((l) => [l, lang(l)]));
const report = { generated: new Date().toISOString(), issue: '#783', per_language: Object.fromEntries(Object.entries(res).map(([l, { out }]) => [l, out])) };

// pooled capture over the five languages (more positives; assumes one sensitivity per instrument across languages)
const allWp = Object.values(res).flatMap(({ wp }) => wp);
report.pooled_capture = { any: capture(allWp, (r) => r.origin && r.origin !== 'X'), N: capture(allWp, (r) => r.origin === 'N'), NV: capture(allWp, (r) => r.origin === 'N' || r.origin === 'V') };

// pace: confirmed N positives by decade of first English translation, each weighted to its frame (pool / well-posed n)
const weight = Object.fromEntries(Object.entries(res).map(([l, { out }]) => [l, out.pool / out.well_posed]));
const Npos = allWp.filter((r) => r.final === 'translated' && r.origin === 'N');
const decade = {};
for (const r of Npos) { const y = r.o.first_english_year; const d = Number.isFinite(y) ? `${Math.floor(y / 10) * 10}s` : 'undated'; (decade[d] ??= { n: 0, works: 0, keys: [] }); decade[d].n++; decade[d].works += weight[r.lang]; decade[d].keys.push(r.key); }
report.pace_by_decade = Object.fromEntries(Object.entries(decade).sort().map(([d, v]) => [d, { ...v, works: Math.round(v.works) }]));
const rate = (from, to, rows) => rows.filter((r) => r.o.first_english_year >= from && r.o.first_english_year <= to).reduce((s, r) => s + weight[r.lang], 0) / (to - from + 1);
const paceB = (from, to) => { const d = []; for (let b = 0; b < B; b++) { const per = Object.values(res).flatMap(({ wp }) => resample(wp)); d.push(rate(from, to, per.filter((r) => r.final === 'translated' && r.origin === 'N'))); } return { per_year: rate(from, to, Npos), lo: q(d, 0.025), hi: q(d, 0.975), n: Npos.filter((r) => r.o.first_english_year >= from && r.o.first_english_year <= to).length }; };
report.pace_per_year = { '1980-2025': paceB(1980, 2025), '1900-1979': paceB(1900, 1979), '1700-1899': paceB(1700, 1899), 'before 1700': paceB(1400, 1699) };

fs.writeFileSync(path.join(DIR, 'two-instrument-783.json'), JSON.stringify(report, null, 2));
const pos = allWp.filter((r) => r.final === 'translated').map((r) => ({ key: r.key, lang: r.lang, work: r.work, author: r.author, title: r.title,
  print_year: r.print_year, n_editions: r.n_editions, periodical_issue: r.periodical_issue, origin: r.origin, origin_evidence: r.o.origin_evidence ?? null,
  composition_language: r.o.composition_language ?? null, composition_year_est: r.o.composition_year_est ?? null,
  first_english_year: r.o.first_english_year ?? null, first_english: r.o.first_english ?? null, first_english_source: r.o.first_english_source ?? null,
  prior: r.o.prior ?? null, evidence_url: r.o.evidence_url ?? null, evidence_strength: r.o.evidence_strength ?? null,
  found_by: { gemini: r.gemini === 'translated', sonnet: r.sonnet === 'translated' }, verified_by: r.o.model, urls_opened: r.o.urls_opened ?? [] }));
fs.writeFileSync(POSITIVES, pos.map((r) => JSON.stringify(r)).join('\n') + '\n');

const pc = (w) => w ? `${(100 * w.p).toFixed(2)}% [${(100 * w.lo).toFixed(2)}–${(100 * w.hi).toFixed(2)}]` : 'n/a';
for (const [l, { out }] of Object.entries(res)) {
  console.log(`${l}: complete ${out.n_complete}/${out.n_drawn} (missing ${JSON.stringify(out.missing)}), well-posed ${out.well_posed}, origins ${JSON.stringify(out.origins)}, X ${out.x_rejected}, untagged ${out.positives_untagged.length}`);
  for (const k of ['N', 'NV', 'any']) console.log(`  ${k.padEnd(3)} ${pc(out[k].all)} (${out[k].all?.k}) ×${out.pool} = ${Math.round(out[k].all.p * out.pool)} [${Math.round(out[k].all.lo * out.pool)}–${Math.round(out[k].all.hi * out.pool)}] | adj ${pc(out.adjusted[k])} = ${Math.round(out.adjusted[k].p * out.pool)} [${Math.round(out.adjusted[k].lo * out.pool)}–${Math.round(out.adjusted[k].hi * out.pool)}]`);
  const c = out.instruments.capture_any; console.log(`  capture any: obs ${c.observed} G ${c.gemini} S ${c.sonnet} both ${c.both} Nhat ${c.Nhat.toFixed(1)} sensG ${c.sens_gemini?.toFixed(2)} sensS ${c.sens_sonnet?.toFixed(2)} union ${c.sens_union?.toFixed(2)}`);
}
console.log('pooled', JSON.stringify(report.pooled_capture));
console.log('pace', JSON.stringify(report.pace_per_year));
console.log(`positives: ${pos.length} -> ${POSITIVES}`);
