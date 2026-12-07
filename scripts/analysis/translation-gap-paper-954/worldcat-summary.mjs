#!/usr/bin/env node
/**
 * Counts for the WorldCat check of the census paper's blind spot (#954): the recall on the 45 known-translated
 * controls, what was found among the 225 works every instrument called untranslated, and the same two figures for
 * WorldCat and the earlier OpenAlex/Crossref probe taken together (a work counts as found if either probe found it).
 *
 * PRIOR ART: scripts/analysis/translation-gap-g-831/tables.py section 4 — the counting rules are copied from it so the
 * figures are comparable: recall = Opus "translated" verdicts / all controls (an "uncertain" is not a find); the hidden
 * rate is confirmed finds / all negatives with a Wilson interval; the corrected bound is the rate's upper limit divided
 * by the recall's lower limit. That script reads two directories of one probe and prints seven other tables; this one
 * reads one blind directory plus its answer key.
 *
 * Usage: node scripts/analysis/translation-gap-paper-954/worldcat-summary.mjs --dir <worldcat-check output dir>
 * Writes <dir>/summary.json and <dir>/tables.md. Calls no model and no network.
 */
import fs from 'node:fs';
import path from 'node:path';
import { wilson } from '../../eval/lib/agreement-stats.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const DIR = arg('dir');
if (!DIR) { console.error('usage: --dir <worldcat-check output dir>'); process.exit(2); }
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..');
const G831 = path.join(REPO, 'scripts/analysis/eval-data/translation-gap-g-831');
const readj = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const last = (rows, ok) => new Map(rows.filter(ok).map((r) => [r.key, r]));

const key = JSON.parse(fs.readFileSync(path.join(DIR, 'answer-key.json'), 'utf8'));
const sample = readj(path.join(DIR, 'sample.jsonl'));
const search = new Map(readj(path.join(DIR, 'search.jsonl')).map((r) => [r.key, r]));
const screen = last(readj(path.join(DIR, 'screen.jsonl')), (r) => !r.fail);
const verify = last(readj(path.join(DIR, 'verify.jsonl')), (r) => r.verdict && r.verdict !== 'FAIL');

// Every work must have reached a definite end: no records, no screened hit, or an Opus verdict.
const unscreened = sample.filter((w) => !screen.has(w.key)).map((w) => w.key);
const unverified = sample.filter((w) => screen.get(w.key)?.hits?.length && !verify.has(w.key)).map((w) => w.key);
if (unscreened.length || unverified.length) {
  console.error(`not finished: ${unscreened.length} works unscreened, ${unverified.length} with hits but no verdict (${[...unscreened, ...unverified].slice(0, 8).join(', ')})`);
  process.exit(1);
}

const pct = (x, d = 1) => `${(100 * x).toFixed(d)}%`;
const ci = ([lo, hi]) => `[${(100 * lo).toFixed(1)}–${(100 * hi).toFixed(1)}]`;
const verdictOf = (k) => verify.get(k)?.verdict || 'not_translated';   // no hit to verify = not found
const prior = (f) => new Map(readj(path.join(G831, f)).filter((r) => r.verdict && r.verdict !== 'FAIL').map((r) => [r.key, r.verdict]));
const priorControl = prior('control-verify.jsonl'), priorProbe = prior('probe-verify.jsonl');

const controls = sample.filter((w) => key[w.key] === 'control'), negatives = sample.filter((w) => key[w.key] === 'negative');
const langs = [...new Set(sample.map((w) => w.lang))];
const count = (ws, f) => ws.filter(f).length;
const found = (w) => verdictOf(w.key) === 'translated';
const unsure = (w) => verdictOf(w.key) === 'uncertain';
const foundEither = (w, p) => found(w) || p.get(w.key) === 'translated';

const cK = count(controls, found), cN = controls.length, recall = wilson(cK, cN);
const nK = count(negatives, found), nU = count(negatives, unsure), nN = negatives.length, rate = wilson(nK, nN);
const corrected = recall[0] ? Math.min(1, rate[1] / recall[0]) : null;
const bK = count(controls, (w) => foundEither(w, priorControl)), bRecall = wilson(bK, cN);
const bN = count(negatives, (w) => foundEither(w, priorProbe)), bRate = wilson(bN, nN);
const bCorrected = bRecall[0] ? Math.min(1, bRate[1] / bRecall[0]) : null;
const pK = count(controls, (w) => priorControl.get(w.key) === 'translated');
const onlyWorldcat = controls.filter((w) => found(w) && priorControl.get(w.key) !== 'translated').map((w) => w.key);
const onlyPrior = controls.filter((w) => !found(w) && priorControl.get(w.key) === 'translated').map((w) => w.key);
const hiddenForm = (w) => ['thesis', 'article', 'appendix'].includes(verify.get(w.key)?.form);

// Origin of each confirmed find among the negatives, set by hand in finds-origin.json. The paper's headline counts
// origin N only, so the N-only rate is the one that bears on it. A find with no origin is an error, not a skip.
const originFile = JSON.parse(fs.readFileSync(path.join(DIR, 'finds-origin.json'), 'utf8'));
const confirmed = negatives.filter(found);
const noOrigin = confirmed.filter((w) => !originFile[w.key]?.origin).map((w) => w.key);
if (noOrigin.length) { console.error(`finds-origin.json has no origin for: ${noOrigin.join(', ')}`); process.exit(1); }
const byOrigin = (o) => count(confirmed, (w) => originFile[w.key].origin === o);
const nKN = byOrigin('N'), rateN = wilson(nKN, nN);
const pointN = (nKN / nN) / (cK / cN), upperN = recall[0] ? Math.min(1, rateN[1] / recall[0]) : null;
const bPointN = (nKN / nN) / (bK / cN), bUpperN = bRecall[0] ? Math.min(1, rateN[1] / bRecall[0]) : null;

// The paper's headline frame is Latin and five European vernaculars. Chinese is counted apart from it, so the Chinese
// works are left out of the rate that the headline scenarios use; Spanish is in the frame but was never in this sample.
const inFrame = (w) => w.lang !== 'chinese';
const fControls = controls.filter(inFrame), fNegatives = negatives.filter(inFrame);
const fK = count(fControls, (w) => foundEither(w, priorControl)), fRecall = wilson(fK, fControls.length);
const fKN = count(fNegatives, (w) => found(w) && originFile[w.key].origin === 'N'), fRateN = wilson(fKN, fNegatives.length);
const fPointN = (fKN / fNegatives.length) / (fK / fControls.length), fUpperN = fRecall[0] ? Math.min(1, fRateN[1] / fRecall[0]) : null;
const frameLangs = langs.filter((L) => L !== 'chinese');

const queries = [...search.values()].flatMap((r) => r.queries);
const finds = negatives.filter((w) => found(w) || unsure(w)).map((w) => {
  const v = verify.get(w.key);
  return { key: w.key, lang: w.lang, verdict: v.verdict, origin: originFile[w.key]?.origin ?? null, extent: v.extent ?? null, form: v.form ?? null, english: v.english ?? null, source_url: v.source_url ?? null };
});

const summary = {
  issue: 954, date: new Date().toISOString().slice(0, 10), source: 'WorldCat Search API v2, brief records, English filter',
  works: sample.length, queries: queries.length, queries_not_200: queries.filter((q) => q.status !== 200).length,
  works_with_records: count(sample, (w) => search.get(w.key).records.length > 0),
  works_with_screened_hits: count(sample, (w) => screen.get(w.key).hits.length > 0),
  controls: { n: cN, found: cK, recall: cK / cN, recall_ci: recall, hidden_form: count(controls, (w) => found(w) && hiddenForm(w)),
    by_language: Object.fromEntries(langs.map((L) => [L, { n: count(controls, (w) => w.lang === L), found: count(controls, (w) => w.lang === L && found(w)) }])) },
  negatives: { n: nN, found: nK, uncertain: nU, rate_ci: rate, corrected_upper: corrected,
    by_language: Object.fromEntries(langs.map((L) => [L, { n: count(negatives, (w) => w.lang === L), found: count(negatives, (w) => w.lang === L && found(w)), uncertain: count(negatives, (w) => w.lang === L && unsure(w)) }])),
    origin_of_found: { N: nKN, V: byOrigin('V'), E: byOrigin('E') }, origin_N_rate: nKN / nN, origin_N_rate_ci: rateN,
    origin_N_corrected_point: pointN, origin_N_corrected_upper: upperN, finds },
  with_openalex_crossref: { controls_found_prior: pK, controls_found_either: bK, recall: bK / cN, recall_ci: bRecall, only_worldcat: onlyWorldcat, only_prior: onlyPrior,
    negatives_found_either: bN, rate_ci: bRate, corrected_upper: bCorrected,
    origin_N_corrected_point: bPointN, origin_N_corrected_upper: bUpperN },
  headline_frame_strata: { languages: frameLangs, not_probed: ['spanish'], controls: fControls.length, controls_found_either: fK, recall: fK / fControls.length, recall_ci: fRecall,
    negatives: fNegatives.length, origin_N_found: fKN, origin_N_rate_ci: fRateN, origin_N_corrected_point: fPointN, origin_N_corrected_upper: fUpperN,
    assumes: 'the probes find hidden translations as often as they found the known ones; uncertain verdicts count as not found; strata pooled without weights' },
};
fs.writeFileSync(path.join(DIR, 'summary.json'), JSON.stringify(summary, null, 1) + '\n');

const md = [
  `### WorldCat check of the blind spot (#954), ${summary.date}`,
  '',
  `WorldCat Search API v2 (key from TU Delft Library), English-language brief records: ${summary.queries} queries for ${summary.works} works, ${summary.queries_not_200} not HTTP 200. ${summary.works_with_records} works returned at least one record; a Sonnet screen kept a candidate for ${summary.works_with_screened_hits}; Opus, with web search, judged each of those. Controls and negatives were shuffled together and judged without their labels.`,
  '',
  '| language | controls | found | negatives | found | uncertain |',
  '|---|---|---|---|---|---|',
  ...langs.map((L) => `| ${L} | ${summary.controls.by_language[L].n} | ${summary.controls.by_language[L].found} | ${summary.negatives.by_language[L].n} | ${summary.negatives.by_language[L].found} | ${summary.negatives.by_language[L].uncertain} |`),
  `| **all** | ${cN} | ${cK} | ${nN} | ${nK} | ${nU} |`,
  '',
  `WorldCat recall on known translations: ${cK} of ${cN}, ${pct(cK / cN)} ${ci(recall)}.`,
  `Hidden translations confirmed among the ${nN} works every instrument called untranslated: ${nK} (${nU} uncertain); rate ${pct(nK / nN, 2)} ${ci(rate)}.`,
  corrected === null ? 'Hidden rate corrected for recall: unbounded.' : `Hidden rate corrected for WorldCat's recall (rate upper bound / recall lower bound): ${pct(corrected, 2)}.`,
  `Origin of the ${nK} confirmed: N (written in the frame's language) ${nKN}, V (the frame's edition is itself a translation from a third language) ${byOrigin('V')}, E (the frame's edition is a translation from English) ${byOrigin('E')}.`,
  `Origin-N hidden rate: ${nKN} of ${nN}, ${pct(nKN / nN, 2)} ${ci(rateN)}. Corrected for WorldCat's recall: point ${pct(pointN, 2)}, upper bound ${pct(upperN, 2)}.`,
  '',
  `Both probes together (found by WorldCat or by the OpenAlex and Crossref probe, which alone found ${pK}): ${bK} of ${cN}, ${pct(bK / cN)} ${ci(bRecall)}. Found only by WorldCat: ${onlyWorldcat.length}; only by the earlier probe: ${onlyPrior.length}.`,
  `Hidden translations confirmed by either probe: ${bN} of ${nN}; rate ${pct(bN / nN, 2)} ${ci(bRate)}.`,
  bCorrected === null ? 'Hidden rate corrected for the combined recall: unbounded.' : `Hidden rate corrected for the combined recall (rate upper bound / recall lower bound): ${pct(bCorrected, 2)}.`,
  `Origin-N hidden rate corrected for the combined recall: point ${pct(bPointN, 2)}, upper bound ${pct(bUpperN, 2)}.`,
  '',
  `Headline-frame strata only (${frameLangs.join(', ')}; Chinese is counted apart from the six-language frame, and Spanish, which is in the frame, was not in this sample): both probes found ${fK} of ${fControls.length} known translations, ${pct(fK / fControls.length)} ${ci(fRecall)}; origin-N hidden rate ${fKN} of ${fNegatives.length}, ${pct(fKN / fNegatives.length, 2)} ${ci(fRateN)}.`,
  `Origin-N hidden rate on the headline-frame strata, corrected for that recall: point ${pct(fPointN, 2)}, upper bound ${pct(fUpperN, 2)}.`,
  'Both corrections assume the probes find hidden translations as often as they found the known ones, count an uncertain verdict as not found, and pool the strata without weights.',
  '',
  ...(finds.length ? ['Negatives with a translated or uncertain verdict:', '', ...finds.map((f) => `- ${f.key} (${f.lang}), ${f.verdict}${f.origin ? `, origin ${f.origin}` : ''}${f.extent ? `, ${f.extent}` : ''}${f.form ? `, ${f.form}` : ''}: ${f.english || ''} ${f.source_url || ''}`.trim())] : []),
  '',
];
fs.writeFileSync(path.join(DIR, 'tables.md'), md.join('\n'));
console.log(md.join('\n'));
