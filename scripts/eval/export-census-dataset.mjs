#!/usr/bin/env node
/**
 * export-census-dataset.mjs — the translation-gap census as a citable dataset (#882, paper #782).
 *
 * PRIOR ART: scripts/eval/export-ft-dataset.mjs — the FT corpus export this follows (deterministic rows, sha256
 * manifest, canary, datasheet copied in). It reads Mongo; this reads only the census's committed eval files, so it is
 * a sibling, not an extension. The per-work vernacular rule is the one in translation-share-two-instrument.mjs (#783,
 * PR #807), restated below because that file is not on main; the export asserts its origin counts against that
 * script's own output (two-instrument-783.json), so the two cannot drift silently.
 *
 * What it packages (all ours, CC BY 4.0):
 *   works.jsonl / works.csv   one row per sampled work in every sample: Latin §5 (n=1,000, #2684), the five
 *                             vernaculars (#783, n=1,000 each), Chinese (Siku Zongmu, #784, n=1,000). Sample key,
 *                             language, stratum and weight, every instrument's verdict, the Opus verdict, origin tag
 *                             (N/V/E/X), composition language, first English year, translation type, evidence URLs.
 *   catalogue-matches.jsonl   the catalogue instrument (#785): per work, the records judged to match, as IDs + links.
 *   work-split.jsonl          the work-split audit (#786, vernacular) and the Latin cluster audit (#7778): k and m.
 *   pace-enumeration.jsonl    the pace enumeration (#787): recent English translations from series lists.
 *   offline-probe-831.jsonl   the robustness probe and control (#831).
 *   recall-tests.jsonl        the recall re-searches (#783 vernacular, #784 Chinese).
 *   samples.json              every sample: frame, pool, n, strata, weights, seed, issue.
 *   estimates/                the estimator outputs (shares, intervals, capture–recapture fits).
 *   works rows `pace832_*`    the #832 pace supplement (PR #955): 2,000 more Latin clusters and 1,000 more non-issue
 *                             vernacular works, with the agy / Sonnet / Opus reads and the Latin cluster audit; its
 *                             estimator outputs are in estimates/pace/. Read from the committed tarball
 *                             eval-data/pace-supplement-832/sample-and-verdicts.tar.gz; the per-work rule restates
 *                             pace-supplement-estimate.mjs loadSet and is asserted against its results-832.json.
 *
 * THIRD-PARTY RULES (#882; see census-dataset-datasheet.md "Excluded fields"):
 *   USTC       record numbers (sn) only, and the newspaper-issue record ids where an issue has no sn. No titles,
 *              authors, imprints or subject classes, anywhere — not in rows, not in estimates. `--with-ustc-fields`
 *              adds them back (from the frames the instruments read, plus imprint and classes from ustc_editions)
 *              once USTC grants reuse. A leak check refuses to write the snapshot if any USTC frame title of 25+
 *              characters appears in a structured (non-model-text) field.
 *   UNESCO IT  no rows, no ids, no titles: Index Translationum matches are dropped from catalogue-matches.jsonl and
 *              counted in manifest.json only.
 *   LoC / Open Library / Wikidata / HathiTrust   record ids and links only.
 *   Siku Zongmu  zh.wikisource transcription of a public-domain 18th-c. catalogue: Chinese title and author kept.
 *   Model text   reasoning, priors, origin evidence: ours, kept. Verbatim `quote` fields (text copied from third-party
 *              pages) are dropped.
 *
 * DETERMINISTIC: rows sorted by (sample, key) with explicit field order; two runs over the same inputs give
 * byte-identical files apart from manifest.generated_at. READ-ONLY: reads files; `--with-ustc-fields` also reads
 * Supabase ustc_editions. Writes nothing but the snapshot directory.
 *
 * Inputs:
 *   scripts/analysis/eval-data/…           committed census files (#2684, #784, #785, #786, #787, #831)
 *   scripts/analysis/eval-data/census-dataset-882/  USTC id maps (Latin from ustc_editions; vernacular from the
 *                                           #7751 phase-11 work graphs #783 drew from)
 *   --inputs-783 DIR                        the #783 per-work verdict files (gitignored there; default
 *                                           scripts/output/translation-share). Their sha256s go in the manifest.
 *
 * Usage:
 *   node scripts/eval/export-census-dataset.mjs --inputs-783 <dir> [--out DIR] [--version YYYY-MM-DD]
 *   node --env-file=.env.production.local scripts/eval/export-census-dataset.mjs ... --with-ustc-fields
 */

import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { CANARY_TEXT } from '../lib/dataset-canary.mjs';
import { flagged as flagged832, probed as probed832 } from '../analysis/pace-supplement-select.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(__dirname, '..', '..');
const EVAL = join(REPO, 'scripts', 'analysis', 'eval-data');
const IDS = join(EVAL, 'census-dataset-882');

const argv = process.argv.slice(2);
const arg = (f, d = null) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : d; };
const VERSION = arg('--version', new Date().toISOString().slice(0, 10));
const OUT = resolve(arg('--out', join(REPO, 'scripts', 'output', `census-dataset-${VERSION}`)));
const IN783 = resolve(arg('--inputs-783', join(REPO, 'scripts', 'output', 'translation-share')));
const WITH_USTC = argv.includes('--with-ustc-fields');

const VERN = ['german', 'french', 'italian', 'spanish', 'dutch'];
// frame sizes and newspaper issues per vernacular frame (translation-share-two-instrument.mjs FRAMES, #783)
const VERN_FRAMES = { german: [221931, 69646], french: [124168, 17599], italian: [68819, 1], spanish: [59582, 5], dutch: [74378, 20958] };

// ── io ─────────────────────────────────────────────────────────────────────
const inputs = {}; // path → sha256, for the manifest
const track = (p) => { const b = readFileSync(p); inputs[p.startsWith(REPO) ? p.slice(REPO.length + 1) : `inputs-783/${p.slice(IN783.length + 1)}`] = createHash('sha256').update(b).digest('hex'); return b; };
const readText = (p) => { const b = track(p); return (p.endsWith('.gz') ? gunzipSync(b) : b).toString('utf8'); };
const rj = (p) => JSON.parse(readText(p));
const rl = (p) => (existsSync(p) ? readText(p).split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const ev = (...p) => join(EVAL, ...p);
const v783 = (f) => join(IN783, f);
const sha256 = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const byKey = (a, b) => a.localeCompare(b, 'en', { numeric: true });

if (!existsSync(v783('german-frame.json'))) {
  console.error(`No #783 inputs in ${IN783} (german-frame.json missing). Pass --inputs-783 <dir>.`);
  process.exit(1);
}

// ── redaction (same rules as export-ft-dataset.mjs) ────────────────────────
const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.-]+\.[a-z]{2,}|[\w.+-]+@[\w-]+\.[a-z]{2,}/gi;
const TOKEN_PARAM_RE = /([?&])(key|token|apikey|api_key|sig|signature|access_token|secret|password)=[^&\s"']*/gi;
const redactions = { emails: 0, token_params: 0 };
function redact(v) {
  if (typeof v === 'string') {
    return v.replace(EMAIL_RE, () => { redactions.emails++; return '[email]'; })
      .replace(TOKEN_PARAM_RE, (_m, sep, k) => { redactions.token_params++; return `${sep}${k}=[redacted]`; });
  }
  if (Array.isArray(v)) return v.map(redact);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redact(x)]));
  return v;
}

// ── verdict normalisation ──────────────────────────────────────────────────
/** translated | not_found | unsure (container and uncertain are not well-posed), as in #783's tri(). */
const tri = (v) => !v ? null : v.relationship === 'container' ? 'unsure'
  : v.translation_verdict === 'translated' ? 'translated' : v.translation_verdict === 'untranslated' ? 'not_found' : 'unsure';
/** last row per key that is not a FAIL (gap-validation-counts.mjs lastGood / two-instrument readV). */
const lastGood = (rows) => { const m = new Map(); for (const r of rows) if (r.translation_verdict && r.translation_verdict !== 'FAIL') m.set(r.key, r); return m; };

/** The instrument fields we publish, in this order. `raw`, `usage`, `quote` and ad-hoc *_note keys are left out. */
const INSTRUMENT_FIELDS = ['model', 'date', 'translation_verdict', 'relationship', 'complete_prior_exists', 'composition_era',
  'composition_year_est', 'composition_language', 'origin', 'origin_evidence', 'prior', 'translator', 'publisher',
  'translation_year', 'first_english_year', 'first_english', 'first_english_source', 'translation_type', 'scholarly',
  'partial_where', 'fullest_english', 'earliest_english_year', 'earliest_english_type', 'earliest_contemporary',
  'earliest_english', 'type_source', 'evidence_url', 'evidence_strength', 'queries', 'sources', 'urls_opened', 'reasoning'];
const pick = (r, fields = INSTRUMENT_FIELDS) => {
  if (!r) return null;
  const o = {};
  for (const f of fields) if (r[f] !== undefined && r[f] !== '' && r[f] !== null) o[f] = r[f];
  return o;
};
const urlish = (u) => typeof u === 'string' && /^https?:\/\//.test(u.trim());
const urls = (...xs) => [...new Set(xs.flat().filter(urlish).map((u) => u.trim()))];

// ── catalogue instrument (#785), shared by every sample ────────────────────
const IT_SOURCES = new Set(['tc:extended_unesco_index_translationum', 'tc:unesco_master']);
const recordLink = (id) => {
  if (id.startsWith('lcw:')) return `https://id.loc.gov/resources/works/${id.slice(4)}`;
  if (id.startsWith('ol:')) return `https://openlibrary.org${id.slice(3)}`;
  if (id.startsWith('hathi:')) return `https://catalog.hathitrust.org/Record/${id.slice(6)}`;
  if (id.startsWith('wd:')) return `https://www.wikidata.org/wiki/${id.slice(3)}`;
  return null;
};
const itTally = { matches_dropped: 0, works_with_it_match: 0, works_with_it_match_by_lang: {}, opus_records_dropped: 0 };
const CAT = new Map();
const catalogueRows = [];
for (const r of rl(ev('catalogue-matches-785.jsonl.gz'))) {
  const it = r.matches.filter((m) => IT_SOURCES.has(m.record?.src));
  if (it.length) { itTally.matches_dropped += it.length; itTally.works_with_it_match++; itTally.works_with_it_match_by_lang[r.lang] = (itTally.works_with_it_match_by_lang[r.lang] || 0) + 1; }
  const itIds = new Set(it.map((m) => m.id));
  const matches = r.matches.filter((m) => !IT_SOURCES.has(m.record?.src)).map((m) => ({
    id: m.id, source: m.record?.src ?? null, relation: m.relation, year: m.record?.year != null && m.record.year !== '' ? String(m.record.year) : null,
    link: recordLink(m.id), why: m.why ?? null,
  }));
  let opus = null;
  if (r.opus_check) {
    const recs = (r.opus_check.records || []).filter((x) => { const drop = itIds.has(x.id); if (drop) itTally.opus_records_dropped++; return !drop; });
    opus = { ...pick(r.opus_check), records: recs.map((x) => ({ id: x.id, same_work_english: x.same_work_english ?? null, link: recordLink(x.id), note: x.note ?? null })) };
  }
  const row = { key: r.key, language: r.lang, stratum: r.stratum, A_web_gemini: r.A, B_web_sonnet: r.B, C_catalogue: r.C,
    final_web: r.final_web, final: r.final, origin: r.origin ?? null, n_candidates: r.n_candidates, judge_model: r.judge_model,
    n_it_matches_dropped: it.length, matches, opus_check: opus };
  CAT.set(r.key, row);
  catalogueRows.push(row);
}

// ── work-split audits ───────────────────────────────────────────────────────
const SPLIT = new Map();
const splitRows = [];
for (const L of VERN) {
  for (const r of rl(ev(`work-split-786-${L}.jsonl`))) {
    const row = { key: r.key, language: L, audit: '#786', judged: r.judged, k: r.k, m: r.m, same_work_phase11_ids: r.same_work || [],
      wikidata_qid: r.wikidata_qid ?? null, confidence: r.confidence ?? null, second_read: r.sonnet ? { model: 'claude-sonnet', model_source: 'typed by the export', k: r.sonnet.k, m: r.sonnet.m, same_work_phase11_ids: r.sonnet.same_work || [], wikidata_qid: r.sonnet.wikidata_qid ?? null } : null };
    SPLIT.set(r.key, row); splitRows.push(row);
  }
}
for (const r of rl(ev('gap-validation-cluster-audit-flash-lite.jsonl'))) {
  if (r.fail) continue;
  // same_work_groups name other clusters by their USTC-derived cluster id: published as a count only
  const row = { key: r.key, language: 'latin', audit: '#7778', judged: true, k: 1 + (r.same_work_groups || []).length, m: Math.max(1, r.member_works || 1),
    same_work_phase11_ids: [], wikidata_qid: null, confidence: r.confidence ?? null, second_read: null, judge: r.judge, note: r.note ?? null };
  SPLIT.set(r.key, row); splitRows.push(row);
}

// ── the works table ─────────────────────────────────────────────────────────
const works = [];
const samples = {};
const ustcTitles = new Set(); // for the leak check
const addTitle = (t) => { if (typeof t === 'string' && t.trim().length >= 25) ustcTitles.add(t.trim()); };

function baseRow(o) {
  // #832 keys are their own namespace (L0000, GES0001…): never look them up in the #785/#786 maps
  const cat = 'cat' in o ? o.cat : CAT.get(o.key) || null;
  const split = 'split' in o ? o.split : SPLIT.get(o.key) || null;
  return {
    sample: o.sample, key: o.key, language: o.language, stratum: o.stratum, weight: o.weight,
    ustc_sns: o.ustc_sns ?? [], ustc_issue_ids: o.ustc_issue_ids ?? [], zongmu_entry: o.zongmu_entry ?? null,
    title_zh: o.title_zh ?? null, author_zh: o.author_zh ?? null, dynasty_group: o.dynasty_group ?? null,
    periodical_issue: o.periodical_issue ?? false, first_print_year: o.first_print_year ?? null, n_editions: o.n_editions ?? null,
    composition_era: o.composition_era ?? null, composition_year_est: o.composition_year_est ?? null,
    composition_language: o.composition_language ?? null,
    verdict_gemini: o.verdict_gemini ?? null, verdict_claude: o.verdict_claude ?? null, verdict_sonnet: o.verdict_sonnet ?? null,
    verdict_tiebreak: o.verdict_tiebreak ?? null,
    verdict_catalogue: cat ? cat.C_catalogue : null, verdict_catalogue_final: cat ? cat.final : null,
    verdict_opus: o.verdict_opus ?? null, final_verdict: o.final_verdict, origin: o.origin ?? null,
    first_english_year: o.first_english_year ?? null, translation_type: o.translation_type ?? null,
    work_split_k: split ? split.k : null, work_split_m: split ? split.m : null,
    pace_recent_832: o.pace_recent_832 ?? null,
    evidence_urls: o.evidence_urls ?? [],
    instruments: o.instruments,
    ...(WITH_USTC ? { ustc_fields: o.ustc_fields ?? null } : {}),
  };
}

// Latin §5, n=1,000 (#2684): two strata of the USTC Latin cluster frame, print year 1480–1620
{
  const frame = rj(ev('gap-validation-n250-frame.json'));
  const results = rj(ev('gap-validation-n250-results.json'));
  const RES = new Map(results.rows.map((r) => [r.key, r]));
  const gem = lastGood(rl(ev('gap-validation-gemini-verdicts.jsonl')));
  const cla = lastGood(rl(ev('gap-validation-claude-verdicts.jsonl')));
  const son = lastGood(rl(ev('gap-validation-sonnet-verdicts.jsonl')));
  const tie = new Map(rl(ev('gap-validation-tiebreak-verdicts.jsonl')).map((r) => [r.key, r]));
  const years = rj(ev('gap-validation-translation-years.json')).years;
  const opus = new Map(rl(ev('translation-gap-g-831', 'latin-origin-type.jsonl')).map((r) => [r.key, r]));
  const sns = rj(join(IDS, 'latin-ustc-sns.json')).sns;
  const pool = { translated: frame.pool_sizes.translated, gap: frame.pool_sizes.gap };
  const n = { translated: frame.strata.translated, gap: frame.strata.gap };
  samples.latin_n1000 = {
    issue: '#2684 (paper §5); origin and type #831', language: 'latin', seed: frame.seed,
    frame: 'USTC Latin work clusters (ustc_editions.work_cluster_id) whose first printing falls in 1480–1620',
    window: frame.window, frame_size: frame.pool_sizes.window_total,
    strata: Object.fromEntries(['translated', 'gap'].map((s) => [s, { definition: s === 'translated' ? 'the pipeline matcher linked an English translation to the cluster' : 'the pipeline matcher found none', pool: pool[s], n: n[s], weight: pool[s] / n[s] }])),
    final_verdict_rule: 'the paper reading: consensus of the Gemini and Claude grounded reads, disagreements settled by the tie-break (gap-validation-n250-results.json rows[].consensus)',
  };
  for (const w of frame.works) {
    addTitle(w.title);
    const r = RES.get(w.key), g = gem.get(w.key), c = cla.get(w.key), s = son.get(w.key), t = tie.get(w.key), o = opus.get(w.key);
    const final = r?.consensus === true ? 'translated' : r?.consensus === false ? 'not_found' : 'unsure';
    works.push(baseRow({
      sample: 'latin_n1000', key: w.key, language: 'latin', stratum: w.label, weight: pool[w.label] / n[w.label],
      ustc_sns: sns[w.key] || [], first_print_year: w.print_year_min, n_editions: w.n_editions,
      composition_era: r?.era ?? null, composition_year_est: g?.composition_year_est ?? c?.composition_year_est ?? null,
      composition_language: o?.composition_language ?? null,
      verdict_gemini: tri(g), verdict_claude: tri(c), verdict_sonnet: tri(s), verdict_tiebreak: t ? (t.complete_prior_exists === false ? 'not_found' : tri(t)) : null,
      verdict_opus: tri(o), final_verdict: final, origin: o?.origin ?? null,
      first_english_year: years[w.key] ?? o?.first_english_year ?? null, translation_type: o?.translation_type ?? null,
      evidence_urls: urls(g?.evidence_url, c?.evidence_url, t?.evidence_url, o?.first_english_source),
      instruments: { gemini: pick(g), claude: pick(c), sonnet: pick(s), tiebreak: pick(t), opus: pick(o) },
      ustc_fields: { title: w.title, author: w.author, print_year_max: w.print_year_max },
    }));
  }
}

// Five vernaculars, n=1,000 each (#783): phase-11 work graphs, works first printed 1400–1700
const originCheck = {};
const ustcV = new Map(rl(join(IDS, 'vernacular-ustc-ids.jsonl.gz')).map((r) => [r.key, r]));
for (const L of VERN) {
  const frame = rj(v783(`${L}-frame.json`));
  const G = lastGood(rl(v783(`${L}-agy-verdicts.jsonl`))), S = lastGood(rl(v783(`${L}-sonnet-verdicts.jsonl`)));
  const O = lastGood(rl(v783(`${L}-opus-verify.jsonl`))), T = lastGood(rl(v783(`${L}-opus-type.jsonl`)));
  const subsample = existsSync(v783(`${L}-issue-subsample.json`));
  const [POOL, ISSUES] = VERN_FRAMES[L];
  const drawn = { newspaper_issue: frame.works.filter((w) => w.periodical_issue).length, non_issue: frame.works.filter((w) => !w.periodical_issue).length };
  const pools = { newspaper_issue: ISSUES, non_issue: POOL - ISSUES };
  samples[`vernacular_${L}_n1000`] = {
    issue: '#783 (PR #807); work split #786', language: L, seed: frame.seed,
    frame: 'phase-11 works (#7751 work graph) with at least one USTC edition first printed 1400–1700', frame_size: POOL,
    strata: Object.fromEntries(['non_issue', 'newspaper_issue'].map((s) => [s, { pool: pools[s], n: drawn[s], weight: drawn[s] ? pools[s] / drawn[s] : null }])),
    note: 'A simple random draw from the whole frame; the two strata are post-strata (a newspaper issue is a work none of whose editions has a USTC number). Sonnet read every non-issue work and a seeded 50 issues per language where an issue subsample exists.',
    final_verdict_rule: 'Gemini (agy) and Sonnet both "not found" = not_found; otherwise the Opus verify read decides, and origin X (the cited evidence does not hold) counts as not_found. A translated newspaper issue gives its tag to every sampled issue of the same title.',
  };
  const rows = [];
  for (const w of frame.works) {
    addTitle(w.title); (w.titles || []).forEach(addTitle);
    const g = G.get(w.key), s = S.get(w.key), o = O.get(w.key);
    let status = 'complete';
    if (!g) status = 'missing_gemini';
    else if (!s && !(w.periodical_issue && subsample)) status = 'missing_sonnet';
    const needsOpus = status === 'complete' && (tri(g) !== 'not_found' || (s && tri(s) !== 'not_found'));
    if (needsOpus && !o) status = 'missing_opus';
    let final = status !== 'complete' ? 'missing' : needsOpus ? tri(o) : 'not_found';
    let origin = final === 'translated' ? (o.origin || null) : null;
    if (final === 'translated' && origin === 'X') final = 'not_found';
    rows.push({ w, g, s, o, final, origin, status, propagated_from: null });
  }
  // one rule per newspaper title (#783): titleKey is the same as translation-share-two-instrument.mjs
  const titleKey = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z ]+/g, ' ')
    .split(/\s+/).filter((x) => x.length > 2 && !/^[ivxlcdm]+$/.test(x) && !['num', 'nro', 'anno'].includes(x)).slice(0, 4).join(' ');
  const byTitle = new Map();
  for (const r of rows) if (r.status === 'complete' && r.w.periodical_issue && r.final === 'translated' && r.origin) byTitle.set(titleKey(r.w.title), r);
  for (const r of rows) {
    const t = r.status === 'complete' && r.w.periodical_issue && byTitle.get(titleKey(r.w.title));
    if (t && r.final !== 'translated') { r.final = 'translated'; r.origin = t.origin; r.propagated_from = t.w.key; }
  }
  const origins = { N: 0, V: 0, E: 0 };
  for (const r of rows) if (r.final === 'translated' && origins[r.origin] !== undefined) origins[r.origin]++;
  originCheck[L] = origins;
  for (const { w, g, s, o, final, origin, status, propagated_from } of rows) {
    const src = propagated_from ? O.get(propagated_from) : o;
    const type = final === 'translated' ? T.get(propagated_from || w.key) : null;
    const u = ustcV.get(w.key);
    if (!u || u.work !== w.work) throw new Error(`USTC id map does not match the #783 frame at ${w.key}`);
    works.push(baseRow({
      sample: `vernacular_${L}_n1000`, key: w.key, language: L, stratum: w.periodical_issue ? 'newspaper_issue' : 'non_issue',
      weight: w.periodical_issue ? pools.newspaper_issue / drawn.newspaper_issue : pools.non_issue / drawn.non_issue,
      ustc_sns: (u.ustc_sns || []).filter((x) => x != null).sort((a, b) => a - b),
      ustc_issue_ids: u.ustc_ids ? [...u.ustc_ids].sort((a, b) => a - b) : [],
      periodical_issue: !!w.periodical_issue, first_print_year: w.print_year, n_editions: w.n_editions,
      composition_era: (o || g)?.composition_era ?? null, composition_year_est: (o || g)?.composition_year_est ?? null,
      composition_language: o?.composition_language ?? null,
      verdict_gemini: tri(g), verdict_sonnet: tri(s), verdict_opus: tri(o),
      final_verdict: final === 'missing' ? 'missing' : final, origin: final === 'missing' ? null : (origin ?? (o?.origin === 'X' ? 'X' : null)),
      first_english_year: final === 'translated' ? (src?.first_english_year ?? null) : null,
      translation_type: type?.translation_type ?? null,
      evidence_urls: urls(g?.evidence_url, s?.evidence_url, o?.evidence_url, o?.first_english_source),
      instruments: { gemini: pick(g), sonnet: pick(s), opus: pick(o), opus_type: pick(type), ...(propagated_from ? { title_rule: { propagated_from } } : {}), ...(status !== 'complete' ? { status } : {}) },
      ustc_fields: { title: w.title, titles: w.titles, author: w.author },
    }));
  }
}
// The per-work rule must reproduce #783's own counts.
{
  const ti = rj(v783('two-instrument-783.json'));
  for (const L of VERN) {
    const want = ti.per_language[L].origins, got = originCheck[L];
    if (JSON.stringify(want) !== JSON.stringify(got)) throw new Error(`${L}: origins ${JSON.stringify(got)} ≠ two-instrument-783.json ${JSON.stringify(want)}`);
  }
}

// Chinese, Siku Quanshu Zongmu n=1,000 (#784)
{
  const blind = rj(ev('siku-census-784', 'siku-blind.json'));
  const fin = rl(ev('siku-census-784', 'siku-final-verdicts.jsonl'));
  const A = lastGood(rl(ev('siku-census-784', 'verdicts-agy.jsonl'))), S = lastGood(rl(ev('siku-census-784', 'verdicts-sonnet.jsonl')));
  const O = lastGood(rl(ev('siku-census-784', 'verdicts-opus.jsonl')));
  const TY = new Map(rj(ev('siku-census-784', 'translation-types.json')).rows.map((r) => [r.key, r]));
  const frameN = rj(ev('siku-census-784', 'zongmu-frame.json')).n;
  samples.chinese_siku_n1000 = {
    issue: '#784 (PR #795)', language: 'chinese', seed: blind.seed,
    frame: 'every entry of the Siku Quanshu Zongmu tiyao (copied and cunmu), from the zh.wikisource transcription of 四庫全書總目提要, juan 1–200',
    frame_size: frameN, strata: { zongmu: { pool: frameN, n: fin.length, weight: frameN / fin.length } },
    final_verdict_rule: 'agy and Sonnet both not_found = not_found; otherwise the Opus verify read decides (siku-final-verdicts.jsonl final). tag N = composed in Chinese with an English translation; partial = only part in English.',
  };
  const map = { translated: 'translated', not_found: 'not_found', unsure: 'unsure' };
  for (const r of fin) {
    const a = A.get(r.key), s = S.get(r.key), o = O.get(r.key), ty = TY.get(r.key);
    works.push(baseRow({
      sample: 'chinese_siku_n1000', key: r.key, language: 'chinese', stratum: 'zongmu', weight: frameN / fin.length,
      zongmu_entry: r.frame_key, title_zh: r.title_zh, author_zh: r.author_zh, dynasty_group: r.dynasty_group,
      composition_era: null, composition_year_est: r.composition_year_est,
      composition_language: r.origin === 'composed_in_chinese' ? 'chinese' : r.origin,
      verdict_gemini: r.agy ?? tri(a), verdict_sonnet: r.sonnet ?? tri(s), verdict_opus: r.verified ?? tri(o),
      final_verdict: map[r.final] ?? r.final, origin: r.final === 'translated' ? (r.tag === 'N' ? 'N' : r.tag) : null,
      first_english_year: r.final === 'translated' ? (ty?.first_year ?? r.first_english_year ?? null) : null,
      translation_type: ty?.type ?? null,
      evidence_urls: urls(a?.evidence_url, s?.evidence_url, o?.evidence_url, r.first_english_source),
      instruments: { gemini: pick(a), sonnet: pick(s), opus: pick(o), final: pick(r, ['part', 'class', 'cunmu', 'dynasty', 'dynasty_from', 'relationship', 'origin', 'origin_source', 'prior', 'translator', 'publisher', 'first_english_year', 'first_english_source', 'evidence_strength', 'agy_no_search']), translation_type: ty ? pick(ty, ['type', 'where', 'has_complete_modern', 'best_year', 'first_year', 'basis', 'doubt']) : null },
    }));
  }
}
// #832 pace supplement (PR #955): 2,000 Latin clusters (SRS of the window minus the June 1,000) and 1,000 non-issue
// vernacular works (proportional to the #783 non-issue frames). Rule = pace-supplement-estimate.mjs loadSet: the Opus
// --verify read is final where there is one; a work neither agy nor Sonnet flagged is negative (agy's read); origin X
// counts as not found. Checked below against results-832.json.
const P832 = ev('pace-supplement-832');
{
  // the committed tarball, read in memory (ustar: 512-byte headers)
  const tarBuf = gunzipSync(track(join(P832, 'sample-and-verdicts.tar.gz')));
  const TAR = new Map();
  for (let off = 0; off + 512 <= tarBuf.length;) {
    const h = tarBuf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a, b) => h.subarray(a, b).toString('utf8').replace(/\0.*$/s, '');
    const name = (str(345, 500) ? `${str(345, 500)}/` : '') + str(0, 100);
    const size = parseInt(str(124, 136).trim() || '0', 8);
    if (h[156] === 48 || h[156] === 0) TAR.set(name.replace(/^\.\//, ''), tarBuf.subarray(off + 512, off + 512 + size).toString('utf8'));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  const tj = (f) => { if (!TAR.has(f)) throw new Error(`#832 tarball has no ${f}`); return JSON.parse(TAR.get(f)); };
  /** pace-supplement-select.mjs readRows: last row per key, a FAIL never replaces a good row */
  const tl = (f) => { const m = new Map(); for (const l of (TAR.get(f) || '').split('\n')) { if (!l.trim()) continue; const r = JSON.parse(l); if (r.translation_verdict !== 'FAIL' || !m.has(r.key)) m.set(r.key, r); } return m; };
  const results = rj(join(P832, 'results-832.json'));
  const inE = rj(join(P832, 'in-e.json'));
  const latinSns = rj(join(IDS, 'latin-832-ustc-sns.json')).sns;
  const vernIds = new Map(rl(join(IDS, 'vernacular-832-ustc-ids.jsonl.gz')).map((r) => [r.key, r]));
  const audit = new Map();
  for (const l of (TAR.get('reads/latin-cluster-audit.jsonl') || '').split('\n')) { if (!l.trim()) continue; const r = JSON.parse(l); if (!r.fail) audit.set(r.key, r); }
  const ok = (v) => v && v.translation_verdict !== 'FAIL';
  const fey = (v) => { const y = parseInt(v?.first_english_year, 10); return Number.isFinite(y) ? y : null; };
  for (const set of ['latin', ...VERN]) {
    const latin = set === 'latin';
    const frame = tj(`frames/${set}-frame.json`);
    const A = tl(`reads/${set}-agy.jsonl`), S = tl(`reads/${set}-sonnet.jsonl`), O = tl(`reads/${set}-opus.jsonl`);
    const pool = latin ? frame.pool_for_draw : frame.pool_783;
    const name = `pace832_${set}`;
    samples[name] = {
      issue: '#832 (PR #955)', language: set, seed: frame.seed,
      frame: latin ? 'USTC Latin work clusters first printed 1480–1620, minus the 1,000 clusters of latin_n1000 (one stratum: the June pipeline-matched / not split could not be rebuilt)'
        : 'non-issue phase-11 works of the #783 frame (#7751 work graph, first printed 1400–1700); the 1,000 were split across the five languages in proportion to frame size',
      frame_size: pool, strata: { [latin ? 'window_rest' : 'non_issue']: { pool, n: frame.works.length, weight: pool / frame.works.length } },
      note: 'Drawn for the pace estimate (first English translations 1980–2025). agy read every work; Sonnet read every agy positive and a seeded 10% of agy negatives (pace-supplement-select.mjs probed(): md5("832:"+key) < 0.10); Opus --verify read every work either flagged. Latin also has a Sonnet cluster audit (work-split.jsonl, audit #832). The estimator (pace-supplement-estimate.mjs) adds these works to the #787 recapture: Latin as a new SRS beside the June 1,000 taken as a census, vernaculars pooled with the #783 non-issue n.',
      final_verdict_rule: 'the Opus --verify read where there is one (origin X = not_found); otherwise not_found, from the agy read, when neither agy nor Sonnet flagged the work. pace_recent_832 = translated, same work, origin N, first English year 1980–2025 (Latin: Opus composition era renaissance_early_modern).',
    };
    const tally = { well_posed: 0, agy_flagged: 0, confirmed_N_translated: 0, confirmed_any_translated: 0, opus_rejected_X: 0, recents: 0, unresolved: 0 };
    for (const w of frame.works) {
      addTitle(w.title); (w.titles || []).forEach(addTitle);
      const a = A.get(w.key), s = S.get(w.key), o = O.get(w.key);
      if (!ok(a)) throw new Error(`#832 ${w.key}: no agy read`);
      const aFlag = flagged832(a), sFlag = ok(s) && flagged832(s), isProbe = !aFlag && probed832(w.key);
      let fin = null, status;
      if (ok(o)) { fin = o; status = 'opus'; } else if (!aFlag && !sFlag && (!isProbe || ok(s))) { fin = a; status = 'negative'; } else status = 'unresolved';
      if (status === 'unresolved') tally.unresolved++;
      if (aFlag) tally.agy_flagged++;
      const wp = fin && fin.relationship !== 'container' && (fin.translation_verdict === 'translated' || fin.translation_verdict === 'untranslated');
      if (wp) tally.well_posed++;
      const trN = fin && fin.translation_verdict === 'translated' && fin.relationship === 'same_work' && fin.origin === 'N';
      if (trN) tally.confirmed_N_translated++;
      if (fin?.translation_verdict === 'translated' && fin.origin !== 'X') tally.confirmed_any_translated++;
      if (fin?.origin === 'X') tally.opus_rejected_X++;
      const recent = !!(trN && fey(fin) >= 1980 && fey(fin) <= 2025 && (!latin || fin.composition_era === 'renaissance_early_modern'));
      if (recent) tally.recents++;
      let final = status === 'unresolved' ? 'missing' : !wp ? 'unsure' : fin.translation_verdict === 'translated' ? 'translated' : 'not_found';
      if (final === 'translated' && fin.origin === 'X') final = 'not_found';
      const au = latin ? audit.get(w.key) : null;
      const split = au ? { k: 1 + (au.same_work_groups || []).length, m: Math.max(1, au.member_works || 1) } : null;
      if (au) splitRows.push({ key: w.key, language: 'latin', audit: '#832', judged: true, k: split.k, m: split.m, same_work_phase11_ids: [], wikidata_qid: null,
        confidence: au.confidence ?? null, second_read: null, judge: au.judge, note: au.note ?? null });
      let ids;
      if (latin) { ids = { ustc_sns: latinSns[w.key] }; if (!ids.ustc_sns) throw new Error(`#832 ${w.key}: no Latin USTC id row`); }
      else { const u = vernIds.get(w.key); if (!u || u.work !== w.work) throw new Error(`#832 USTC id map does not match the frame at ${w.key}`); ids = { ustc_sns: u.ustc_sns }; }
      const je = recent ? inE[w.key] : null;
      if (recent && !je) throw new Error(`#832 recent ${w.key} has no in-e.json judgment`);
      works.push(baseRow({
        sample: name, key: w.key, language: set, stratum: latin ? 'window_rest' : 'non_issue', weight: pool / frame.works.length, cat: null, split,
        ...ids, first_print_year: latin ? w.print_year_min : w.print_year, n_editions: w.n_editions,
        composition_era: (o || a)?.composition_era ?? null, composition_year_est: (o || a)?.composition_year_est ?? null,
        composition_language: o?.composition_language ?? null,
        verdict_gemini: tri(a), verdict_sonnet: ok(s) ? tri(s) : null, verdict_opus: ok(o) ? tri(o) : null,
        final_verdict: final, origin: ok(o) && o.translation_verdict === 'translated' ? (o.origin ?? null) : null,
        first_english_year: final === 'translated' ? fey(fin) : null, pace_recent_832: recent,
        evidence_urls: urls(a?.evidence_url, s?.evidence_url, o?.evidence_url, o?.first_english_source),
        instruments: { gemini: pick(a), sonnet: pick(s), opus: pick(o), sonnet_probe: isProbe,
          ...(recent ? { pace: { in_E: !!je.in_E, E_row: je.E_row ?? null, note: je.note ?? null, unit: split ? 1 / split.k : 1 } } : {}) },
        ustc_fields: latin ? { title: w.title, author: w.author, print_year_max: w.print_year_max } : { title: w.title, titles: w.titles, author: w.author },
      }));
    }
    // reproduce pace-supplement-estimate.mjs's own counts
    const want = results.status[set];
    for (const k of Object.keys(tally)) {
      const wv = k === 'recents' ? want.recents.length : want[k];
      if (wv !== tally[k]) throw new Error(`#832 ${set}: ${k} ${tally[k]} ≠ results-832.json ${wv}`);
    }
  }
}
works.sort((a, b) => a.sample.localeCompare(b.sample) || byKey(a.key, b.key));

// ── pace enumeration (#787) ────────────────────────────────────────────────
const paceRows = rl(ev('pace-enumeration-787.jsonl')).map((r) => ({
  id: r.id, series_source: r.src, series: r.series, pub_year_listed: r.pub_year_listed, english_title: r.english_title, translator: r.translator,
  orig_author: r.orig_author, orig_title: r.orig_title, language: r.lang, listing_url: r.listing_url, stratum: r.stratum, work_key: r.work_key,
  counted: r.counted, year: r.year, comp_year: r.comp_year, frame_first_year: r.frame_first_year, final_by: r.final_by,
  agy_counted: r.agy_counted ?? null, opus_counted: r.opus_counted ?? null,
  agy: r.agy ? pick(r.agy, ['frame_link', 'frame_note', 'origin', 'composition_year_est', 'composition_era', 'extent', 'pub_year', 'first_english', 'first_english_year', 'earlier', 'evidence_url', 'reasoning']) : null,
  opus: r.opus ? pick(r.opus, ['frame_link', 'frame_note', 'origin', 'composition_year_est', 'composition_era', 'extent', 'pub_year', 'first_english', 'first_english_year', 'earlier', 'evidence_url', 'reasoning']) : null,
})).sort((a, b) => byKey(a.id, b.id));

// ── #831 offline probe and control ─────────────────────────────────────────
const probeRows = [];
for (const kind of ['probe', 'control']) {
  const sample = new Map(rl(ev('translation-gap-g-831', `${kind}-sample.jsonl`)).map((r) => [r.key, r]));
  const screen = new Map(rl(ev('translation-gap-g-831', `${kind}-screen.jsonl`)).map((r) => [r.key, r]));
  const verify = new Map(rl(ev('translation-gap-g-831', `${kind}-verify.jsonl`)).map((r) => [r.key, r]));
  for (const [key, s] of sample) {
    addTitle(s.title);
    const sc = screen.get(key), v = verify.get(key);
    probeRows.push({ set: kind, key, language: s.lang, pool: s.pool, weight: s.weight, n_records_screened: sc?.n_records ?? null,
      screen_hits: (sc?.hits || []).map((h) => ({ id: h.id, source: h.src, type: h.type ?? null, year: h.year ?? null, link: urlish(h.url) ? h.url : null, why: h.why ?? null })),
      verify: v ? { model: v.model, verdict: v.verdict, extent: v.extent ?? null, form: v.form ?? null, hidden: v.hidden ?? null, english: v.english ?? null, source_url: v.source_url ?? null, urls_opened: v.urls_opened ?? null, reasoning: v.reasoning ?? v[' reasoning'] ?? null } : null });
  }
}
probeRows.sort((a, b) => a.set.localeCompare(b.set) || byKey(a.key, b.key));

// ── recall tests ───────────────────────────────────────────────────────────
const recallRows = [];
for (const L of VERN) {
  const RV = lastGood(rl(v783(`${L}-recall-agy-verdicts.jsonl`))), RS = lastGood(rl(v783(`${L}-recall-verdicts.jsonl`))), RO = lastGood(rl(v783(`${L}-recall-verify.jsonl`)));
  if (!existsSync(v783(`${L}-recall-in.json`))) continue;
  for (const w of rj(v783(`${L}-recall-in.json`)).works) {
    recallRows.push({ test: '#783 recall', language: L, key: w.key, read_gemini: tri(RV.get(w.key)), read_sonnet: tri(RS.get(w.key)), verify_opus: tri(RO.get(w.key)), origin: RO.get(w.key)?.origin ?? null,
      instruments: { gemini: pick(RV.get(w.key)), sonnet: pick(RS.get(w.key)), opus: pick(RO.get(w.key)) } });
  }
}
{
  const RA = lastGood(rl(ev('siku-census-784', 'recall-verdicts-agy.jsonl'))), RS = lastGood(rl(ev('siku-census-784', 'recall-verdicts-sonnet.jsonl'))), RO = lastGood(rl(ev('siku-census-784', 'recall-verdicts-opus.jsonl')));
  for (const w of rj(ev('siku-census-784', 'siku-recall-blind.json')).works) {
    recallRows.push({ test: '#784 recall', language: 'chinese', key: w.key, read_gemini: tri(RA.get(w.key)), read_sonnet: tri(RS.get(w.key)), verify_opus: tri(RO.get(w.key)), origin: RO.get(w.key)?.origin ?? null,
      instruments: { gemini: pick(RA.get(w.key)), sonnet: pick(RS.get(w.key)), opus: pick(RO.get(w.key)) } });
  }
}
recallRows.sort((a, b) => a.test.localeCompare(b.test) || a.language.localeCompare(b.language) || byKey(a.key, b.key));

// ── estimates: copied, with USTC titles/authors stripped (kept under --with-ustc-fields) ──
const USTC_KEYS = new Set(['title', 'titles', 'author', 'imprint', 'cid', 'work_cluster_id', 'example', 'place', 'printer']);
const stripped = { estimate_fields_removed: 0 };
function stripUstc(v, path = []) {
  if (Array.isArray(v)) return v.map((x) => stripUstc(x, path));
  if (v && typeof v === 'object') {
    const chinese = path.includes('chinese') || path.includes('zongmu');
    const o = {};
    for (const [k, x] of Object.entries(v)) {
      if (!WITH_USTC && !chinese && USTC_KEYS.has(k) && (typeof x === 'string' || Array.isArray(x))) { stripped.estimate_fields_removed++; continue; }
      // periodical-titles.json: `key` of a newspaper title group is the title head itself
      if (!WITH_USTC && k === 'key' && path.at(-1) === 'top' && typeof x === 'string') { stripped.estimate_fields_removed++; continue; }
      o[k] = stripUstc(x, [...path, k]);
    }
    return o;
  }
  return v;
}
const ESTIMATES = [
  ['latin/gap-validation-n250-results.json', ev('gap-validation-n250-results.json'), '§5.1–5.3 per-work scoring, precision, κ, Rogan–Gladen'],
  ['latin/gap-validation-n250-estimate.json', ev('gap-validation-n250-estimate.json'), '§5.4 debiased population estimate'],
  ['latin/gap-validation-n250-estimate-sonnet.json', ev('gap-validation-n250-estimate-sonnet.json'), '§5.6 Sonnet-alone reading'],
  ['latin/gap-validation-counts.json', ev('gap-validation-counts.json'), '§5.6–5.9 three readings, absolute counts, pace, capture'],
  ['latin/gap-validation-translation-years.json', ev('gap-validation-translation-years.json'), '§5.9 first-English years of the 79 translated Renaissance works'],
  ['vernacular/two-instrument-783.json', v783('two-instrument-783.json'), '#783 per-language shares, capture–recapture, recall, types, pace by decade'],
  ['vernacular/summary-783.json', v783('summary.json'), '#783 Gemini-vs-final agreement and corrected shares'],
  ['vernacular/work-split-786-estimate.json', ev('work-split-786-estimate.json'), '#786 work-split correction'],
  ['chinese/siku-estimate.json', ev('siku-census-784', 'siku-estimate.json'), '#784 shares, capture–recapture, by dynasty and part'],
  ['chinese/dynasty-audit.json', ev('siku-census-784', 'dynasty-audit.json'), '#784 dynasty assignment audit'],
  ['catalogue/catalogue-instrument-785-fit.json', ev('catalogue-instrument-785-fit.json'), '#785 three-source capture–recapture fits'],
  ['pace/pace-enumeration-787-recapture.json', ev('pace-enumeration-787-recapture.json'), '#787 recapture of sample recents by the enumeration'],
  ['pace/results-832.json', ev('pace-supplement-832', 'results-832.json'), '#832 pace re-estimate (Latin, composite, vernacular) and the Renaissance Latin share on n = 3,000'],
  ['pace/recapture-832.json', ev('pace-supplement-832', 'recapture-832.json'), '#832 estimator input: #787 recapture with the new recents'],
  ['pace/in-e-832.json', ev('pace-supplement-832', 'in-e.json'), '#832 hand judgments: is each new recent already in the enumeration E?'],
  ['robustness-831/fix1-report.json', ev('translation-gap-g-831', 'fix1-report.json'), '#831 fix 1 (catalogue additions take Opus origin)'],
  ['robustness-831/fix1-cr-N.json', ev('translation-gap-g-831', 'fix1-cr-N.json'), '#831 fix 1 capture–recapture, N'],
  ['robustness-831/fix1-cr-any.json', ev('translation-gap-g-831', 'fix1-cr-any.json'), '#831 fix 1 capture–recapture, any'],
  ['robustness-831/fix2-report.json', ev('translation-gap-g-831', 'fix2-report.json'), '#831 fix 2 (web positives take Opus origin)'],
  ['robustness-831/fix2-cr-N.json', ev('translation-gap-g-831', 'fix2-cr-N.json'), '#831 fix 2 capture–recapture, N'],
  ['robustness-831/fix2-cr-any.json', ev('translation-gap-g-831', 'fix2-cr-any.json'), '#831 fix 2 capture–recapture, any'],
  ['robustness-831/tiers.json', ev('translation-gap-g-831', 'tiers.json'), '#831 numerator tiers (any / complete / modern complete)'],
  ['robustness-831/periodical-titles.json', ev('translation-gap-g-831', 'periodical-titles.json'), '#831 newspaper title policy (counts only)'],
  ['robustness-831/tables.md', ev('translation-gap-g-831', 'tables.md'), '#831 the tables as published'],
];

// ── leak check: no USTC frame title in any structured field ────────────────
const MODEL_TEXT = new Set(['reasoning', 'prior', 'origin_evidence', 'note', 'why', 'frame_note', 'earlier', 'queries', 'sources', 'first_english', 'fullest_english', 'earliest_english', 'partial_where', 'basis', 'english', 'type_source', 'evidence_url', 'urls_opened', 'first_english_source', 'records', 'instruments', 'verify', 'screen_hits', 'opus_check', 'matches', 'agy', 'opus', 'english_title', 'orig_title', 'ustc_fields']);
function structuredStrings(v, out = [], k = null) {
  if (k && MODEL_TEXT.has(k)) return out;
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => structuredStrings(x, out));
  else if (v && typeof v === 'object') for (const [kk, x] of Object.entries(v)) structuredStrings(x, out, kk);
  return out;
}
function leakCheck(label, obj) {
  if (WITH_USTC) return;
  const hay = structuredStrings(obj).join('\n');
  for (const t of ustcTitles) if (hay.includes(t)) throw new Error(`USTC title leaked into ${label}: "${t.slice(0, 60)}…"`);
}

// ── --with-ustc-fields: imprint and subject classes from ustc_editions ─────
if (WITH_USTC) {
  const { createClient } = await import('@supabase/supabase-js');
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const all = [...new Set(works.flatMap((w) => w.ustc_sns))];
  const ed = new Map();
  for (let i = 0; i < all.length; i += 500) {
    const { data, error } = await sb.from('ustc_editions').select('sn,title,author_1,imprint,year,classification_1,classification_2,classification_3,classification_4').in('sn', all.slice(i, i + 500)).range(0, 999);
    if (error) throw error;
    for (const r of data) ed.set(r.sn, { sn: r.sn, title: r.title, author: r.author_1, imprint: r.imprint, year: r.year, classes: [r.classification_1, r.classification_2, r.classification_3, r.classification_4].filter(Boolean) });
  }
  for (const w of works) if (w.ustc_fields) w.ustc_fields.editions = w.ustc_sns.map((sn) => ed.get(sn) ?? { sn });
}

// ── write ───────────────────────────────────────────────────────────────────
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const written = [];
const put = (rel, text) => { const p = join(OUT, rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); written.push(rel); };
const jsonl = (rows) => rows.map((r) => JSON.stringify(redact(r))).join('\n') + '\n';
const csvCell = (v) => { if (v == null) return ''; const s = Array.isArray(v) ? v.join('|') : typeof v === 'object' ? JSON.stringify(v) : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csv = (cols, rows) => [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\n') + '\n';

for (const w of works) leakCheck(`works ${w.key}`, w);
leakCheck('catalogue-matches', catalogueRows);
leakCheck('work-split', splitRows);
leakCheck('offline-probe', probeRows);
leakCheck('recall-tests', recallRows);

const WORK_COLS = ['sample', 'key', 'language', 'stratum', 'weight', 'ustc_sns', 'ustc_issue_ids', 'zongmu_entry', 'title_zh', 'author_zh', 'dynasty_group',
  'periodical_issue', 'first_print_year', 'n_editions', 'composition_era', 'composition_year_est', 'composition_language',
  'verdict_gemini', 'verdict_claude', 'verdict_sonnet', 'verdict_tiebreak', 'verdict_catalogue', 'verdict_catalogue_final', 'verdict_opus',
  'final_verdict', 'origin', 'first_english_year', 'translation_type', 'work_split_k', 'work_split_m', 'pace_recent_832', 'evidence_urls'];
put('works.jsonl', jsonl(works));
put('works.csv', csv(WORK_COLS, redact(works)));
put('catalogue-matches.jsonl', jsonl(catalogueRows.sort((a, b) => a.language.localeCompare(b.language) || byKey(a.key, b.key))));
put('work-split.jsonl', jsonl(splitRows.sort((a, b) => a.language.localeCompare(b.language) || byKey(a.key, b.key))));
put('pace-enumeration.jsonl', jsonl(paceRows));
put('offline-probe-831.jsonl', jsonl(probeRows));
put('recall-tests.jsonl', jsonl(recallRows));
put('samples.json', JSON.stringify(samples, null, 2) + '\n');
const estimateIndex = [];
for (const [rel, src, what] of ESTIMATES) {
  if (!existsSync(src)) throw new Error(`missing estimator output ${src}`);
  if (src.endsWith('.md')) { put(`estimates/${rel}`, readText(src)); }
  else {
    // JSON with bare Infinity/NaN (Python writers) is read as text and rewritten as null
    const obj = stripUstc(JSON.parse(readText(src).replace(/:\s*(-?Infinity|NaN)\b/g, ': null')));
    leakCheck(`estimates/${rel}`, obj);
    put(`estimates/${rel}`, JSON.stringify(obj, null, 2) + '\n');
  }
  estimateIndex.push({ file: `estimates/${rel}`, what });
}

const counts = {
  works: works.length,
  by_sample: Object.fromEntries(Object.keys(samples).sort().map((s) => [s, works.filter((w) => w.sample === s).length])),
  final_verdict_by_sample: Object.fromEntries(Object.keys(samples).sort().map((s) => [s, works.filter((w) => w.sample === s).reduce((m, w) => { m[w.final_verdict] = (m[w.final_verdict] || 0) + 1; return m; }, {})])),
  origin_by_sample: Object.fromEntries(Object.keys(samples).sort().map((s) => [s, works.filter((w) => w.sample === s && w.final_verdict === 'translated').reduce((m, w) => { const k = w.origin ?? 'untagged'; m[k] = (m[k] || 0) + 1; return m; }, {})])),
  catalogue_rows: catalogueRows.length, catalogue_matches_kept: catalogueRows.reduce((n, r) => n + r.matches.length, 0),
  work_split_rows: splitRows.length, pace_rows: paceRows.length, probe_rows: probeRows.length, recall_rows: recallRows.length,
  ustc_sns: works.reduce((n, w) => n + w.ustc_sns.length, 0), ustc_issue_ids: works.reduce((n, w) => n + w.ustc_issue_ids.length, 0),
};

// README (template + generated file index) and DATASHEET, both carrying the canary
const tpl = readFileSync(join(__dirname, 'census-dataset-readme.md'), 'utf8');
const fileTable = ['| file | rows | what |', '|---|---|---|',
  `| works.jsonl / works.csv | ${works.length} | one row per sampled work, every sample (csv: flat columns; jsonl adds each instrument's full read) |`,
  `| catalogue-matches.jsonl | ${catalogueRows.length} | #785 catalogue instrument per work: matched record ids and links |`,
  `| work-split.jsonl | ${splitRows.length} | #786 vernacular work-split audit, #7778 Latin cluster audit, #832 Latin cluster audit |`,
  `| pace-enumeration.jsonl | ${paceRows.length} | #787 English translations enumerated from series |`,
  `| offline-probe-831.jsonl | ${probeRows.length} | #831 offline-translation probe and control |`,
  `| recall-tests.jsonl | ${recallRows.length} | #783 and #784 recall re-searches |`,
  '| samples.json | – | frames, strata, pools, weights, seeds, verdict rules |',
  ...estimateIndex.map((e) => `| ${e.file} | – | ${e.what} |`)].join('\n');
put('README.md', tpl.replace('{{CANARY}}', CANARY_TEXT).replace('{{VERSION}}', VERSION).replace('{{FILES}}', fileTable)
  .replace('{{USTC_MODE}}', WITH_USTC ? 'This snapshot was built WITH `--with-ustc-fields`: rows carry USTC titles, authors, imprints and classes.' : 'This snapshot carries USTC record numbers only (see DATASHEET, Excluded fields).'));
put('DATASHEET.md', readFileSync(join(__dirname, 'census-dataset-datasheet.md'), 'utf8').replace('{{CANARY}}', CANARY_TEXT));
put('CANARY.txt', CANARY_TEXT + '\n');

let gitSha = 'unknown';
try { gitSha = execSync('git rev-parse HEAD', { cwd: REPO, encoding: 'utf8' }).trim(); } catch { /* outside a checkout */ }
const manifest = {
  dataset: 'sourcelibrary-translation-gap-census',
  version: VERSION,
  generated_at: new Date().toISOString(),
  git_sha: gitSha,
  license: 'CC-BY-4.0',
  generator: 'scripts/eval/export-census-dataset.mjs',
  with_ustc_fields: WITH_USTC,
  pending: [],
  counts,
  third_party: {
    ustc: WITH_USTC ? 'titles, authors, imprints and classes INCLUDED (--with-ustc-fields)' : 'record numbers (sn) and newspaper-issue record ids only',
    unesco_index_translationum: { policy: 'no rows, ids or titles; aggregate counts only', ...itTally },
    estimate_fields_removed: stripped.estimate_fields_removed,
  },
  redactions,
  inputs: Object.fromEntries(Object.entries(inputs).sort(([a], [b]) => a.localeCompare(b))),
  files: Object.fromEntries(written.sort().map((f) => [f, { sha256: sha256(join(OUT, f)) }])),
};
writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

console.log(`Done: ${written.length + 1} files in ${OUT}`);
console.log(JSON.stringify(counts, null, 1));
console.log(`IT matches dropped: ${itTally.matches_dropped} (${itTally.works_with_it_match} works); estimate fields stripped: ${stripped.estimate_fields_removed}; redactions ${JSON.stringify(redactions)}`);
