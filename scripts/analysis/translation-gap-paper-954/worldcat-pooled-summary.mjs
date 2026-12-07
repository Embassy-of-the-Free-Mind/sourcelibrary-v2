#!/usr/bin/env node
/**
 * Counts for the two WorldCat waves of the census paper's blind-spot check (#954 wave 1, #1217 wave 2), pooled on the
 * paper's six-language frame (Latin, German, French, Italian, Dutch, Spanish). WorldCat alone is the instrument for both
 * the recall and the rate: wave 2 was not put through the OpenAlex/Crossref probe, so wave 1's "both probes" figure is
 * not pooled. Chinese (wave 1 only) is reported per language and kept out of every pooled denominator.
 *
 * PRIOR ART: scripts/analysis/translation-gap-paper-954/worldcat-summary.mjs — the counting rules are its rules (recall =
 * Opus "translated" verdicts / all controls; "uncertain" is not a find; hidden rate = origin-N finds / all negatives,
 * Wilson interval; corrected point = rate / recall; corrected upper = rate upper / recall lower). It reads one wave and
 * writes into that wave's folder; wave 1's files must stay byte-identical (the paper's ledger points at them), so this
 * sibling reads both waves and writes only into wave 2's folder.
 *
 * Usage: node scripts/analysis/translation-gap-paper-954/worldcat-pooled-summary.mjs
 * Writes worldcat-api-wave2/summary.json and worldcat-api-wave2/tables.md. Calls no model and no network.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { wilson } from '../../eval/lib/agreement-stats.mjs';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..');
const EV = path.join(REPO, 'scripts/analysis/eval-data/translation-gap-paper-954');
const W1 = path.join(EV, 'worldcat-api'), W2 = path.join(EV, 'worldcat-api-wave2');
const FRAME = ['latin', 'german', 'french', 'italian', 'dutch', 'spanish'];
// A file committed gzipped (over 1 MB) is read from its .gz when the plain copy is absent.
const readj = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : zlib.gunzipSync(fs.readFileSync(`${f}.gz`)).toString('utf8'))
  .split('\n').filter(Boolean).map((l) => JSON.parse(l));
const last = (rows, ok) => new Map(rows.filter(ok).map((r) => [r.key, r]));

function loadWave(dir, wave) {
  const key = JSON.parse(fs.readFileSync(path.join(dir, 'answer-key.json'), 'utf8'));
  const sample = readj(path.join(dir, 'sample.jsonl'));
  const search = new Map(readj(path.join(dir, 'search.jsonl')).map((r) => [r.key, r]));
  const screen = last(readj(path.join(dir, 'screen.jsonl')), (r) => !r.fail);
  const verify = last(readj(path.join(dir, 'verify.jsonl')), (r) => r.verdict && r.verdict !== 'FAIL');
  const origin = JSON.parse(fs.readFileSync(path.join(dir, 'finds-origin.json'), 'utf8'));
  const unscreened = sample.filter((w) => !screen.has(w.key)).map((w) => w.key);
  const unverified = sample.filter((w) => screen.get(w.key)?.hits?.length && !verify.has(w.key)).map((w) => w.key);
  if (unscreened.length || unverified.length) {
    console.error(`wave ${wave} not finished: ${unscreened.length} unscreened, ${unverified.length} with hits but no verdict`);
    process.exit(1);
  }
  const verdict = (k) => verify.get(k)?.verdict || 'not_translated';   // no hit to verify = not found
  const works = sample.map((w) => ({ key: w.key, lang: w.lang, wave, role: key[w.key], verdict: verdict(w.key), v: verify.get(w.key) || null,
    n_records: search.get(w.key).records.length, screened_hits: screen.get(w.key).hits.length, queries: search.get(w.key).queries }));
  const bad = works.filter((w) => w.role === 'negative' && w.verdict === 'translated' && !origin[w.key]?.origin).map((w) => w.key);
  if (bad.length) { console.error(`wave ${wave}: finds-origin.json has no origin for ${bad.join(', ')}`); process.exit(1); }
  for (const w of works) w.origin = w.role === 'negative' && w.verdict === 'translated' ? origin[w.key].origin : null;
  return works;
}

const all = [...loadWave(W1, 1), ...loadWave(W2, 2)];
const combined = JSON.parse(fs.readFileSync(path.join(EV, 'combined-n.json'), 'utf8'));
const untranslated = Object.fromEntries(FRAME.map((L) => {
  const c = L === 'latin' ? combined.latin : combined.langs[L];
  return [L, c.frame_works - c.N_works];
}));
const U = FRAME.reduce((s, L) => s + untranslated[L], 0);

const pct = (x, d = 2) => (x === null ? 'unbounded' : `${(100 * x).toFixed(d)}%`);
const ci = ([lo, hi], d = 1) => `[${(100 * lo).toFixed(d)}–${(100 * hi).toFixed(d)}]`;
const isFound = (w) => w.verdict === 'translated';
const isN = (w) => isFound(w) && w.origin === 'N';
// The headline counts a work translated "whole or in a substantial part"; an excerpt find would not count there.
const isNSub = (w) => isN(w) && ['complete', 'substantial'].includes(w.v?.extent);

function block(ws, pred = isN) {
  const C = ws.filter((w) => w.role === 'control'), Ng = ws.filter((w) => w.role === 'negative');
  const cK = C.filter(isFound).length, nK = Ng.filter(pred).length;
  const recall = wilson(cK, C.length), rate = wilson(nK, Ng.length);
  return {
    controls: C.length, controls_found: cK, recall: cK / C.length, recall_ci: recall,
    negatives: Ng.length, negatives_found: Ng.filter(isFound).length, uncertain: Ng.filter((w) => w.verdict === 'uncertain').length,
    origin_N: nK, origin_N_rate: nK / Ng.length, origin_N_rate_ci: rate,
    corrected_point: cK ? (nK / Ng.length) / (cK / C.length) : null,
    corrected_upper: recall[0] ? Math.min(1, rate[1] / recall[0]) : null,
  };
}
function perLang(ws, L) {
  const C = ws.filter((w) => w.lang === L && w.role === 'control'), Ng = ws.filter((w) => w.lang === L && w.role === 'negative');
  const f = Ng.filter(isFound);
  return { controls: C.length, controls_found: C.filter(isFound).length, negatives: Ng.length, found: f.length,
    N: f.filter((w) => w.origin === 'N').length, V: f.filter((w) => w.origin === 'V').length, E: f.filter((w) => w.origin === 'E').length,
    X: f.filter((w) => w.origin === 'X').length, uncertain: Ng.filter((w) => w.verdict === 'uncertain').length };
}

// The pooled sample has 200 negatives in each frame language; the frame does not (Latin is 39% of it). The weighted
// rate gives each language its share of the frame's untranslated works (frame_works - N_works, combined-n.json), the
// count the paper multiplies the rate by. Its interval is Wilson on Kish's effective sample size, n_eff = 1 / sum(W^2/n).
function weighted(ws, pred = isN) {
  let p = 0, inv = 0;
  const by = {};
  for (const L of FRAME) {
    const Ng = ws.filter((w) => w.lang === L && w.role === 'negative');
    const k = Ng.filter(pred).length, Wt = untranslated[L] / U;
    by[L] = { weight: Wt, n: Ng.length, origin_N: k };
    p += Wt * (k / Ng.length); inv += (Wt * Wt) / Ng.length;
  }
  const nEff = 1 / inv;
  return { by_language: by, rate: p, n_eff: nEff, rate_ci: wilson(p * nEff, nEff) };
}

const frame = all.filter((w) => FRAME.includes(w.lang));
const pooled = block(frame), wave1 = block(frame.filter((w) => w.wave === 1)), wave2 = block(frame.filter((w) => w.wave === 2));
const wt = weighted(frame);
const wRecall = pooled.recall_ci;
wt.corrected_point = wt.rate / pooled.recall;
wt.corrected_upper = Math.min(1, wt.rate_ci[1] / wRecall[0]);
const pooledSub = block(frame, isNSub), wtSub = weighted(frame, isNSub);
// Sensitivity: every uncertain verdict on a negative counted as an origin-N find (the opposite of the main rule).
const isNorU = (w) => isN(w) || (w.role === 'negative' && w.verdict === 'uncertain');
const wtUnc = weighted(frame, isNorU);
wtUnc.corrected_point = wtUnc.rate / pooled.recall;
wtUnc.corrected_upper = Math.min(1, wtUnc.rate_ci[1] / wRecall[0]);
wtSub.corrected_point = wtSub.rate / pooled.recall;
wtSub.corrected_upper = Math.min(1, wtSub.rate_ci[1] / wRecall[0]);

const ORDER = [...FRAME, 'chinese'];
const langs = (wave) => [...new Set(all.filter((w) => w.wave === wave).map((w) => w.lang))].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
const finds = all.filter((w) => w.role === 'negative' && (isFound(w) || w.verdict === 'uncertain')).map((w) => ({
  key: w.key, wave: w.wave, lang: w.lang, verdict: w.verdict, origin: w.origin, extent: w.v?.extent ?? null, form: w.v?.form ?? null,
  english: w.v?.english ?? null, source_url: w.v?.source_url ?? null,
}));
const w2 = all.filter((w) => w.wave === 2), q2 = w2.flatMap((w) => w.queries);
const summary = {
  issue: [954, 1217], source: 'WorldCat Search API v2, brief records, English filter; WorldCat alone for recall and rate',
  wave2_fetch: { works: w2.length, queries_200: q2.filter((q) => q.status === 200).length, works_no_query: w2.filter((w) => w.queries.every((q) => q.status === 'no_query')).map((w) => w.key),
    works_with_records: w2.filter((w) => w.n_records > 0).length, records: w2.reduce((s, w) => s + w.n_records, 0), works_with_screened_hits: w2.filter((w) => w.screened_hits > 0).length },
  per_language: { wave1: Object.fromEntries(langs(1).map((L) => [L, perLang(all.filter((w) => w.wave === 1), L)])),
    wave2: Object.fromEntries(langs(2).map((L) => [L, perLang(w2, L)])) },
  frame_languages: FRAME, chinese: 'wave 1 only; outside the frame; in no pooled denominator',
  pooled, wave1_frame: wave1, wave2_frame: wave2,
  weighted: { ...wt, untranslated_by_language: untranslated, recall_used: 'pooled, unweighted (controls are every remaining known translation, too few per language to weight)' },
  complete_or_substantial_only: { pooled: pooledSub, weighted: wtSub },
  uncertain_counted_as_N: { weighted: wtUnc },
  paper_uses: 'weighted',
  assumes: 'WorldCat finds hidden translations as often as it found the known ones; an uncertain verdict counts as not found',
  finds,
};
fs.writeFileSync(path.join(W2, 'summary.json'), JSON.stringify(summary, null, 1) + '\n');

const ctlN = FRAME.map((L) => frame.filter((w) => w.lang === L && w.role === 'control').length);
const ctlRange = `${Math.min(...ctlN)} to ${Math.max(...ctlN)}`;
const row = (L, r) => `| ${L} | ${r.controls} | ${r.controls_found} | ${r.negatives} | ${r.found} | ${r.N} / ${r.V} / ${r.E} / ${r.X} | ${r.uncertain} |`;
const tot = (pl) => Object.values(pl).reduce((a, r) => Object.fromEntries(Object.keys(r).map((k) => [k, (a[k] || 0) + r[k]])), {});
const n = (x) => x.toLocaleString('en-US');
const line = (name, b) => [
  `**${name}.** WorldCat recall on known translations: ${b.controls_found} of ${b.controls}, ${pct(b.recall, 1)} ${ci(b.recall_ci)}. ` +
  `Origin-N hidden rate: ${b.origin_N} of ${n(b.negatives)}, ${pct(b.origin_N_rate)} ${ci(b.origin_N_rate_ci, 2)}. ` +
  `Corrected for recall: point ${pct(b.corrected_point)}, upper bound ${pct(b.corrected_upper)}.`,
];
const md = [
  `### WorldCat check of the blind spot, both waves (#954, #1217), ${new Date().toISOString().slice(0, 10)}`,
  '',
  `Wave 2 (#1217): ${summary.wave2_fetch.works.toLocaleString('en-US')} works (1,000 every instrument called untranslated, 70 known translations), none of them in wave 1. ` +
  `${summary.wave2_fetch.queries_200.toLocaleString('en-US')} WorldCat queries answered with HTTP 200 (three author queries the server answered with 500 on every try were replaced by a narrower stand-in). ` +
  `One work, ${summary.wave2_fetch.works_no_query.join(', ')} (French), has a blank title and no author, so nothing could be searched; it stays in the sample as searched with no records. ` +
  `${summary.wave2_fetch.works_with_records} works returned at least one record (${summary.wave2_fetch.records.toLocaleString('en-US')} records); a Sonnet screen kept a candidate for ${summary.wave2_fetch.works_with_screened_hits}; Opus, with web search, judged each of those. ` +
  'Controls and negatives were shuffled together and judged without their labels. Wave 1 (#954, 270 works) is in `../worldcat-api/`, unchanged.',
  '',
  'Origin of a find: N written in the frame edition\'s language; V the frame edition is itself a translation from a third language; E it is a translation from English; X not this work after all. Only N counts against the paper\'s headline.',
  '',
  ...[1, 2].flatMap((wv) => {
    const pl = summary.per_language[`wave${wv}`];
    return [`Wave ${wv}:`, '', '| language | controls | found | negatives | found | N / V / E / X | uncertain |', '|---|---|---|---|---|---|---|',
      ...Object.entries(pl).map(([L, r]) => row(L, r)), row('**all**', tot(pl)), ''];
  }),
  'Frame languages (latin, german, french, italian, dutch, spanish), WorldCat alone. Chinese is in wave 1 only and in none of these lines.',
  '',
  ...line('Wave 1', wave1), '',
  ...line('Wave 2', wave2), '',
  ...line('Pooled', pooled), '',
  `**Pooled, weighted by language.** The pooled sample has 200 negatives in each language; the frame's untranslated works are ${FRAME.map((L) => `${L} ${pct(untranslated[L] / U, 1)}`).join(', ')}. ` +
  `Weighted by those shares the origin-N hidden rate is ${pct(wt.rate)} ${ci(wt.rate_ci, 2)} (Wilson on Kish's effective n = ${Math.round(wt.n_eff)}). ` +
  `Corrected for the pooled recall: point ${pct(wt.corrected_point)}, upper bound ${pct(wt.corrected_upper)}.`,
  '',
  `Unrounded, for headline-scenarios.py: weighted corrected point ${pct(wt.corrected_point, 4)}, upper bound ${pct(wt.corrected_upper, 4)}.`,
  '',
  `The paper uses the weighted figures, because it multiplies the rate by the frame\'s untranslated works, where the languages are not equal. The recall stays pooled and unweighted: the controls are every known translation the panel confirmed, ${ctlRange} per language, too few to weight.`,
  '',
  `**Complete or substantial finds only** (the headline counts a work translated whole or in a substantial part; ${frame.filter((w) => isN(w) && !isNSub(w)).map((w) => w.key).join(' and ')} are excerpts): ${pooledSub.origin_N} of ${n(pooledSub.negatives)}, ${pct(pooledSub.origin_N_rate)} ${ci(pooledSub.origin_N_rate_ci, 2)}; weighted ${pct(wtSub.rate)} ${ci(wtSub.rate_ci, 2)}, corrected point ${pct(wtSub.corrected_point)}, upper bound ${pct(wtSub.corrected_upper)}. The paper's rows count every origin-N find, excerpts included, so they lean high.`,
  '',
  `**Every uncertain verdict counted as an origin-N find** (${frame.filter((w) => w.role === 'negative' && w.verdict === 'uncertain').length} in the frame languages, the opposite of the rule above): weighted ${pct(wtUnc.rate)} ${ci(wtUnc.rate_ci, 2)}, corrected point ${pct(wtUnc.corrected_point)}, upper bound ${pct(wtUnc.corrected_upper)}.`,
  '',
  'Every correction assumes WorldCat finds hidden translations as often as it found the known ones, and counts an uncertain verdict as not found. Wave 1\'s figures with the OpenAlex and Crossref probe (34 of 45 found by either) are in `../worldcat-api/tables.md` and are not pooled here.',
  '',
  'Negatives with a translated or uncertain verdict:',
  '',
  ...finds.map((f) => `- ${f.key} (wave ${f.wave}, ${f.lang}), ${f.verdict}${f.origin ? `, origin ${f.origin}` : ''}${f.extent ? `, ${f.extent}` : ''}${f.form ? `, ${f.form}` : ''}: ${f.english || ''} ${f.source_url || ''}`.trim()),
  '',
];
fs.writeFileSync(path.join(W2, 'tables.md'), md.join('\n'));
console.log(md.join('\n'));
