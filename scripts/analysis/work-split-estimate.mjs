#!/usr/bin/env node
/**
 * Estimator for the vernacular work-split audit (#786): split factor k per sampled phase-11 work, and the translated
 * count per language corrected for it, the way translation-gap-paper.md §5.10 corrects the Latin clusters.
 *
 * A sampled work holds m works and its work is spread over k phase-11 works (k = 1 + same-work groups the judge named,
 * a floor: only the candidates shown could be named). It counts as m/k works, and a translated one as 1/k translated
 * works. Newspaper issues are k = m = 1 (not judged). Totals scale the sample means by the frame pool; intervals are a
 * 2,000-rep bootstrap over works (seed 786).
 *
 * Translation verdicts (the binary rule of translation-share-estimate.mjs: translated vs not found, unsure left out):
 * --verdicts <lang>=<final-verdicts.jsonl>[,...] and --tags <origin-tags.json>[,...] (N/V/E/X hand tags; X is not a
 * positive). A work with no verdict is outside the translated estimate but inside the split and denominator ones.
 *
 * PRIOR ART: scripts/analysis/gap-validation-counts.mjs — the §5.10 arithmetic (m/k, 1/k, split and over-merge rates,
 *   mean k translated vs untranslated, bootstrap) over the Latin cluster audit; it is wired to the June Latin frame and
 *   its stratified weights. This reads the uniform phase-11 frames instead, so every work weighs pool/n.
 *
 * Usage: node scripts/analysis/work-split-estimate.mjs --dir <audit dir> --frames <translation-share dir>
 *          --verdicts french=F,german=G --tags T1,T2 [--judge agy] [--json out.json] [--export DIR]
 */
import fs from 'node:fs';
import path from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const DIR = arg('dir'), FRAMES = arg('frames'), JUDGE = arg('judge', 'agy'), B = Number(arg('boot', 2000));
const LANGS = String(arg('langs', 'french,italian,spanish,dutch,german')).split(',');
const rdl = (f) => fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)) : [];
const VERD = new Map(String(arg('verdicts', '')).split(',').filter(Boolean).map((s) => s.split('=')));
const TAGS = {};
for (const f of String(arg('tags', '')).split(',').filter(Boolean)) Object.assign(TAGS, JSON.parse(fs.readFileSync(f, 'utf8')));
function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const q = (s, p) => s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))];
const r3 = (x) => (x == null || !Number.isFinite(x) ? null : +x.toFixed(4));

function load(lang) {
  const fr = JSON.parse(fs.readFileSync(path.join(FRAMES, `${lang}-frame.json`), 'utf8'));
  const aud = new Map(rdl(path.join(DIR, `${lang}-${JUDGE}.jsonl`)).filter((r) => !r.fail).map((r) => [r.key, r]));
  const fin = new Map(rdl(VERD.get(lang) || '').map((r) => [r.key, r]));
  const rows = fr.works.map((w) => {
    const a = aud.get(w.key), v = fin.get(w.key), tag = TAGS[w.key];
    const issue = !!w.periodical_issue;
    const tr = !v ? null : v.final === 'translated' && tag !== 'X' ? 1 : v.final === 'not_found' || (v.final === 'translated' && tag === 'X') ? 0 : null;
    return { key: w.key, issue, judged: issue || !!a, k: issue ? 1 : a?.k ?? null, m: issue ? 1 : a?.member_works ?? null,
      channels: a ? [...new Set((a.same_work_groups || []).map((g) => g.channel))] : [], wd: a?.wikidata_work?.qid ?? null,
      tr, n: tr == null ? null : tr && tag === 'N' ? 1 : 0, nv: tr == null ? null : tr && (tag === 'N' || tag === 'V') ? 1 : 0, tag };
  });
  return { pool: fr.pool, rows };
}

// all statistics on one (re)sample
function stats(rows, pool) {
  const J = rows.filter((r) => r.k != null), nJ = J.length;
  const NI = J.filter((r) => !r.issue);
  const sum = (xs, f) => xs.reduce((s, x) => s + f(x), 0);
  const out = {
    n_judged: nJ, n_not_issue: NI.length,
    split_rate: sum(NI, (r) => (r.k > 1 ? 1 : 0)) / NI.length,
    over_merge_rate: sum(NI, (r) => (r.m > 1 ? 1 : 0)) / NI.length,
    mean_k: sum(NI, (r) => r.k) / NI.length,
    variant_split_rate: sum(NI, (r) => (r.channels.includes('name_variant') ? 1 : 0)) / NI.length,
    wikidata_rate: sum(NI, (r) => (r.wd ? 1 : 0)) / NI.length,
    works_factor: sum(J, (r) => r.m / r.k) / nJ,            // corrected works per phase-11 work
    works_factor_no_merge: sum(J, (r) => 1 / r.k) / nJ,
    works_factor_not_issue: sum(NI, (r) => r.m / r.k) / NI.length,
  };
  out.works_corrected = pool.all * out.works_factor;
  out.works_corrected_no_merge = pool.all * out.works_factor_no_merge;
  out.works_corrected_not_issue = pool.notIssue * out.works_factor_not_issue;
  const V = J.filter((r) => r.tr != null);
  out.n_verdict = V.length;
  if (V.length) {
    for (const [name, f] of [['any', (r) => r.tr], ['N', (r) => r.n], ['NV', (r) => r.nv]]) {
      const pos = V.filter((r) => f(r));
      out[`${name}_positives`] = pos.length;
      out[`${name}_share_raw`] = pos.length / V.length;
      out[`${name}_count_raw`] = pool.all * pos.length / V.length;
      out[`${name}_count_corrected`] = pool.all * sum(V, (r) => f(r) / r.k) / V.length;
      out[`${name}_share_corrected`] = sum(V, (r) => f(r) / r.k) / sum(V, (r) => r.m / r.k);
      const VNI = V.filter((r) => !r.issue);
      out[`${name}_count_corrected_not_issue`] = VNI.length ? pool.notIssue * sum(VNI, (r) => f(r) / r.k) / VNI.length : null;
      out[`${name}_mean_k_positive`] = pos.length ? sum(pos, (r) => r.k) / pos.length : null;
    }
    const neg = V.filter((r) => !r.tr && !r.issue);
    out.mean_k_untranslated_not_issue = neg.length ? sum(neg, (r) => r.k) / neg.length : null;
  }
  return out;
}

const res = {};
for (const lang of LANGS) {
  const { pool, rows } = load(lang);
  const issueShare = rows.filter((r) => r.issue).length / rows.length;
  const P = { all: pool, notIssue: Math.round(pool * (1 - issueShare)) };
  const point = stats(rows, P);
  // the not-issue pool comes from the phase-11 report via the frame share; the draws use the same P
  const rng = mulberry32(786), draws = {};
  for (let b = 0; b < B; b++) {
    const s = Array.from({ length: rows.length }, () => rows[Math.floor(rng() * rows.length)]);
    for (const [k, v] of Object.entries(stats(s, P))) if (Number.isFinite(v)) (draws[k] ??= []).push(v);
  }
  const ci = {};
  for (const [k, v] of Object.entries(point)) { const d = (draws[k] || []).sort((a, b) => a - b); ci[k] = { point: r3(v), lo: d.length ? r3(q(d, 0.025)) : null, hi: d.length ? r3(q(d, 0.975)) : null }; }
  // k distribution (not-issue works)
  const ks = rows.filter((r) => r.k != null && !r.issue).map((r) => r.k);
  const dist = { 1: 0, 2: 0, 3: 0, '4-5': 0, '6-10': 0, '11+': 0 };
  for (const k of ks) dist[k === 1 ? 1 : k === 2 ? 2 : k === 3 ? 3 : k <= 5 ? '4-5' : k <= 10 ? '6-10' : '11+']++;
  res[lang] = { pool: P, n: rows.length, k_distribution: dist, k_max: ks.length ? Math.max(...ks) : null, positives: rows.filter((r) => r.tr === 1).map((r) => ({ key: r.key, tag: r.tag, k: r.k, m: r.m, wd: r.wd })), stats: ci };
}

const fmt = (x, pct) => (x?.point == null ? '—' : pct ? `${(x.point * 100).toFixed(1)}% [${(x.lo * 100).toFixed(1)}–${(x.hi * 100).toFixed(1)}]` : `${Math.round(x.point).toLocaleString('en-US')} [${Math.round(x.lo).toLocaleString('en-US')}–${Math.round(x.hi).toLocaleString('en-US')}]`);
for (const [lang, r] of Object.entries(res)) {
  const s = r.stats;
  console.log(`\n${lang}: pool ${r.pool.all.toLocaleString('en-US')} (not issues ~${r.pool.notIssue.toLocaleString('en-US')}); judged ${s.n_judged.point}/${r.n}; verdicts ${s.n_verdict.point}`);
  console.log(`  split ${fmt(s.split_rate, 1)}; over-merge ${fmt(s.over_merge_rate, 1)}; via a name variant ${fmt(s.variant_split_rate, 1)}; mean k ${s.mean_k.point?.toFixed(2)}; k dist ${JSON.stringify(r.k_distribution)} max ${r.k_max}`);
  console.log(`  Wikidata work item ${fmt(s.wikidata_rate, 1)}`);
  console.log(`  works corrected ${fmt(s.works_corrected)} (no over-merge ${fmt(s.works_corrected_no_merge)}; not issues ${fmt(s.works_corrected_not_issue)})`);
  for (const n of ["any", "N", "NV"]) if (s[`${n}_positives`]?.point) console.log(`  ${n}: ${s[`${n}_positives`].point} positives, mean k ${s[`${n}_mean_k_positive`].point?.toFixed(2)}; raw ${fmt(s[`${n}_count_raw`])} (${fmt(s[`${n}_share_raw`], 1)}) -> corrected ${fmt(s[`${n}_count_corrected`])} (${fmt(s[`${n}_share_corrected`], 1)}); not issues ${fmt(s[`${n}_count_corrected_not_issue`])}`);
  if (s.mean_k_untranslated_not_issue?.point != null) console.log(`  mean k untranslated (not issues) ${s.mean_k_untranslated_not_issue.point.toFixed(2)}`);
}
// ---- --export DIR: one compact row per sampled work (the committed record; raw judge replies stay in --dir)
if (arg('export')) for (const lang of LANGS) {
  const fr = JSON.parse(fs.readFileSync(path.join(FRAMES, `${lang}-frame.json`), 'utf8'));
  const pick = (f) => new Map(rdl(f).filter((r) => !r.fail).map((r) => [r.key, r]));
  const A = pick(path.join(DIR, `${lang}-${JUDGE}.jsonl`)), S = pick(path.join(DIR, `${lang}-sonnet.jsonl`)), I = pick(path.join(DIR, `${lang}-issue-${JUDGE}.jsonl`));
  const lines = fr.works.map((w) => {
    const a = A.get(w.key) || I.get(w.key), s = S.get(w.key);
    return JSON.stringify({ key: w.key, work: w.work, periodical_issue: !!w.periodical_issue, judged: !!a,
      k: a ? a.k : w.periodical_issue ? 1 : null, m: a ? a.member_works : w.periodical_issue ? 1 : null,
      same_work: a ? (a.same_work_groups || []).map((g) => ({ work: g.work, channel: g.channel })) : [],
      wikidata_qid: a?.wikidata_work?.qid ?? null, confidence: a?.confidence ?? null,
      sonnet: s ? { k: s.k, m: s.member_works, same_work: (s.same_work_groups || []).map((g) => g.work), wikidata_qid: s.wikidata_work?.qid ?? null } : null });
  });
  fs.writeFileSync(path.join(arg('export'), `work-split-786-${lang}.jsonl`), lines.join('\n') + '\n');
}

// ---- the check on k = m = 1 for newspaper issues: a seeded 50 per language judged like any other work (--issues-sample)
const issueCheck = {};
for (const lang of LANGS) {
  const I = rdl(path.join(DIR, `${lang}-issue-${JUDGE}.jsonl`)).filter((r) => !r.fail);
  if (!I.length) continue;
  const n = I.length, split = I.filter((r) => r.k > 1).length, merge = I.filter((r) => r.member_works > 1).length;
  const factor = I.reduce((s, r) => s + r.member_works / r.k, 0) / n;
  issueCheck[lang] = { n, split, over_merge: merge, mean_k: +(I.reduce((s, r) => s + r.k, 0) / n).toFixed(3), works_factor: +factor.toFixed(4),
    split_keys: I.filter((r) => r.k > 1).map((r) => r.key) };
  console.log(`\nissue check ${lang} (n=${n}): split ${split}, over-merge ${merge}, mean k ${issueCheck[lang].mean_k}, m/k ${issueCheck[lang].works_factor} (assumed 1)`);
}
if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify({ judge: JUDGE, date: new Date().toISOString(), langs: res, issue_check: issueCheck }, null, 2));

// ---- agreement: the agy judge against the Sonnet subset (same packets, one work per call)
const agree = {};
for (const lang of LANGS) {
  const A = new Map(rdl(path.join(DIR, `${lang}-agy.jsonl`)).filter((r) => !r.fail).map((r) => [r.key, r]));
  const S = rdl(path.join(DIR, `${lang}-sonnet.jsonl`)).filter((r) => !r.fail && A.has(r.key));
  if (!S.length) continue;
  let both = 0, splitA = 0, splitS = 0, agreeSplit = 0, jac = 0, nJac = 0, mergeA = 0, mergeS = 0, wdAgree = 0, wdA = 0, wdS = 0, kA = 0, kS = 0, invA = 0, invS = 0;
  for (const s of S) {
    const a = A.get(s.key); both++;
    const ga = new Set((a.same_work_groups || []).map((g) => g.work)), gs = new Set((s.same_work_groups || []).map((g) => g.work));
    if (ga.size) splitA++; if (gs.size) splitS++; if (!!ga.size === !!gs.size) agreeSplit++;
    if (ga.size || gs.size) { const inter = [...ga].filter((x) => gs.has(x)).length; jac += inter / new Set([...ga, ...gs]).size; nJac++; }
    if (a.member_works > 1) mergeA++; if (s.member_works > 1) mergeS++;
    const wa = a.wikidata_work?.qid || null, ws = s.wikidata_work?.qid || null; if (wa === ws) wdAgree++; if (wa) wdA++; if (ws) wdS++;
    kA += a.k; kS += s.k; invA += a.member_works / a.k; invS += s.member_works / s.k;
  }
  const po = agreeSplit / both, pa = splitA / both, ps = splitS / both, pe = pa * ps + (1 - pa) * (1 - ps);
  agree[lang] = { n: both, split_agree: +po.toFixed(3), kappa: +((po - pe) / (1 - pe)).toFixed(3), split_agy: splitA, split_sonnet: splitS,
    jaccard_same_work_sets: nJac ? +(jac / nJac).toFixed(3) : null, over_merge_agy: mergeA, over_merge_sonnet: mergeS,
    wikidata_agree: +(wdAgree / both).toFixed(3), wikidata_agy: wdA, wikidata_sonnet: wdS,
    mean_k_agy: +(kA / both).toFixed(3), mean_k_sonnet: +(kS / both).toFixed(3), works_factor_agy: +(invA / both).toFixed(4), works_factor_sonnet: +(invS / both).toFixed(4) };
  console.log(`\nagreement ${lang} (n=${both}): split ${agree[lang].split_agree} κ=${agree[lang].kappa} (agy ${splitA}, sonnet ${splitS}); Jaccard ${agree[lang].jaccard_same_work_sets}; over-merge agy ${mergeA} / sonnet ${mergeS}; Wikidata same ${agree[lang].wikidata_agree} (agy ${wdA}, sonnet ${wdS}); mean k ${agree[lang].mean_k_agy} / ${agree[lang].mean_k_sonnet}; m/k ${agree[lang].works_factor_agy} / ${agree[lang].works_factor_sonnet}`);
}
if (arg('json')) { const j = JSON.parse(fs.readFileSync(arg('json'), 'utf8')); j.agreement = agree; fs.writeFileSync(arg('json'), JSON.stringify(j, null, 2)); }
