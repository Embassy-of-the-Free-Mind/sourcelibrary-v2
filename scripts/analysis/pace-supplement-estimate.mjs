#!/usr/bin/env node
/**
 * #832 pace supplement: the #787 difference estimator re-run with 2,000 more Latin works and 1,000 more vernacular
 * works, and the Renaissance-composed Latin translated share on n = 3,000.
 *
 * PRIOR ART: scripts/analysis/pace-capture-recapture.mjs (#787) — the estimator itself (|E| exact + Σ w·unit of
 * sample recents not in E, bootstrap over sample units, B = 5000, YEARS = 46, +3%/+5% scenarios). That script reads a
 * fixed recapture file and runs on import, and every substratum is resampled; the June Latin 1,000 here is a CENSUS
 * term (it stands only for itself), so the logic is repeated here with a `census` flag rather than imported.
 * gap-validation-counts.mjs (§5) — the Renaissance share definitions (cluster share, work share with m/k units), reused.
 *
 * Final verdict per new work: the Opus --verify read (gap-validation-cli-adjudicate.mjs, #807 version) when there is
 * one; a work neither agy nor Sonnet flagged is negative; a flagged work whose Opus read FAILed is UNRESOLVED (listed).
 * A counted recent: translation_verdict translated, relationship same_work, origin N, first_english_year 1980–2025;
 * Latin also Opus composition_era renaissance_early_modern; Latin unit 1/k (k = 1 + same_work_groups, Sonnet audit).
 * Sensitivity probe: a recent that only the Sonnet read of a probed agy negative found stands for
 * (agy negatives / probed agy negatives) such works.
 *
 * Latin (estimator B): the June 1,000 enter as a census (weight 1, #787's units and in_E unchanged) and the new SRS of
 * the other 164,481 window clusters is expanded by 164,481 / n. The June stratified estimate (A, = #787) is the
 * "before"; the composite (700/2700)·A + (2000/2700)·B, fixed weights, is reported alongside.
 * Vernacular: per language one non-issue substratum (every N positive in #783 is a non-issue work): pool = #783
 * non-issue frame, n = #783 non-issue well-posed n + new well-posed n, units = #787's units + new recents.
 * Chinese: unchanged from #787.
 *
 * in_E for new recents is judged by hand (author/title against pace-enumeration-787.jsonl) and read from --in-e
 * (key → {in_E, E_row, note}); --candidates prints E rows that share an author surname or title word, to judge from.
 *
 * --full-second (#1006): Latin only. Sonnet has read EVERY agy negative, not the 10% probe, so an agy negative is
 * settled only by its own Sonnet read (no read = unresolved), the probe multiplier is 1, and the Renaissance share
 * gains a Chapman two-search adjustment: among the confirmed positives (Opus final), n1 = agy said translated,
 * n2 = Sonnet said translated, m = both; N̂ = (n1+1)(n2+1)/(m+1) − 1 (as translation-share-two-instrument.mjs, #783)
 * scales the share's numerator by N̂/observed, recomputed in every bootstrap replicate. Without the flag the output is
 * byte-for-byte #832's (results-832.json).
 *
 * Usage: node scripts/analysis/pace-supplement-estimate.mjs --dir $JOB_SCRATCH [--in-e file] [--candidates]
 *          [--recap-out file] [--json out.json] [--full-second]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRng } from '../eval/lib/paired-stats.mjs';
import { readRows, flagged, probed } from './pace-supplement-select.mjs';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const EVAL = path.join(__dir, 'eval-data');
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const has = (k) => process.argv.includes(`--${k}`);
const rdl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const DIR = arg('dir', process.env.JOB_SCRATCH);
const FULL = has('full-second');  // #1006: every Latin agy negative has a Sonnet read
const YEARS = 46, B = 5000, RECENT = [1980, 2025];
const LANGS = ['german', 'french', 'italian', 'spanish', 'dutch'];
// #783 non-issue frame and non-issue well-posed n (note 2026-11-23-vernacular-translation-share-n1000-783.md:
// frame − newspaper issues; well-posed n minus issues in the draw: de 998−314, fr 841, it 979, es 994, nl 717)
const NONISSUE_POOL = { german: 221931 - 69646, french: 124168 - 17599, italian: 68819 - 1, spanish: 59582 - 5, dutch: 74378 - 20958 };
const NONISSUE_N783 = { german: 998 - 314, french: 841, italian: 979, spanish: 994, dutch: 717 };
const LATIN_REST = 164481, JUNE_N = 1000;

const E = rdl(path.join(EVAL, 'pace-enumeration-787.jsonl'));
const R787 = JSON.parse(fs.readFileSync(path.join(EVAL, 'pace-enumeration-787-recapture.json'), 'utf8'));
const IN_E = fs.existsSync(arg('in-e', '')) ? JSON.parse(fs.readFileSync(arg('in-e'), 'utf8')) : {};

// ---------- verdicts per set ----------
const fey = (v) => { const y = parseInt(v?.first_english_year, 10); return Number.isFinite(y) ? y : null; };
function loadSet(set) {
  const blind = JSON.parse(fs.readFileSync(path.join(DIR, 'frames', `${set}-blind.json`), 'utf8'));
  const R = path.join(DIR, 'reads');
  const agyFiles = fs.readdirSync(R).filter((f) => f.startsWith(`${set}-agy`) && f.endsWith('.jsonl') && !f.includes('.all.')).map((f) => path.join(R, f));
  const agy = readRows(agyFiles), son = readRows([path.join(R, `${set}-sonnet.jsonl`)]), opus = readRows([path.join(R, `${set}-opus.jsonl`)]);
  const ok = (v) => v && v.translation_verdict !== 'FAIL';
  const rows = [], full = FULL && set === 'latin';
  for (const w of blind.works) {
    const a = agy.get(w.key); if (!ok(a)) { rows.push({ w, status: 'no_agy' }); continue; }
    const s = son.get(w.key), o = opus.get(w.key);
    const aFlag = flagged(a), sFlag = ok(s) && flagged(s), isProbe = !aFlag && (full ? true : probed(w.key));
    let fin, status;
    if (ok(o)) { fin = o; status = 'opus'; }
    else if (!aFlag && !sFlag && (!isProbe || ok(s))) { fin = a; status = 'negative'; }
    else { fin = null; status = 'unresolved'; }
    rows.push({ w, a, s, o, fin, status, aFlag, sFlag, isProbe });
  }
  const done = rows.filter((r) => r.status !== 'no_agy');
  const agyNeg = done.filter((r) => !r.aFlag), probedNeg = agyNeg.filter((r) => r.isProbe && ok(r.s));
  return { set, blind, rows, done, agyNeg: agyNeg.length, probedNeg: probedNeg.length, full };
}
const isLatinSet = (set) => set === 'latin';
const wellPosed = (r) => r.fin && r.fin.relationship !== 'container' && (r.fin.translation_verdict === 'translated' || r.fin.translation_verdict === 'untranslated');
const translatedN = (v) => v && v.translation_verdict === 'translated' && v.relationship === 'same_work' && v.origin === 'N';
const isRecent = (r, set) => r.fin && translatedN(r.fin) && fey(r.fin) >= RECENT[0] && fey(r.fin) <= RECENT[1]
  && (!isLatinSet(set) || r.fin.composition_era === 'renaissance_early_modern');

const AUDIT = new Map();
const auditFile = path.join(DIR, 'reads', 'latin-cluster-audit.jsonl');
if (fs.existsSync(auditFile)) for (const r of rdl(auditFile)) if (!r.fail) AUDIT.set(r.key, { k: 1 + (r.same_work_groups || []).length, m: Math.max(1, r.member_works || 1) });

function recentsOf(S) {
  const mult = S.probedNeg ? S.agyNeg / S.probedNeg : 0;
  return S.done.filter((r) => isRecent(r, S.set)).map((r) => {
    const probeOnly = !r.aFlag;
    const k = isLatinSet(S.set) ? (AUDIT.get(r.w.key)?.k ?? 1) : 1;
    const je = IN_E[r.w.key];
    return { key: r.w.key, year: fey(r.fin), unit: (1 / k) * (probeOnly ? mult : 1), k, probe_only: probeOnly,
      in_E: !!je?.in_E, E_row: je?.E_row ?? null, note: je?.note ?? (je ? null : 'in_E not yet judged'),
      author: r.w.author, title: (r.w.title || '').slice(0, 80), first_english: r.fin.first_english || r.fin.prior,
      first_english_source: r.fin.first_english_source || r.fin.evidence_url };
  });
}

// ---------- estimator (#787's, with census substrata) ----------
const countedIds = new Set(E.filter((r) => r.counted).map((r) => r.id));
const covered = (u) => u.in_E && (!u.E_row || countedIds.has(u.E_row));
function eventsOf(stratum) {
  const m = new Map();
  for (const r of E) if (r.stratum === stratum && r.counted) { const p = m.get(r.work_key); if (!p || r.year < p.year) m.set(r.work_key, r); }
  return m.size;
}
function estimateReps(st, stratum, seed) {
  const rnd = makeRng(seed), nE = eventsOf(stratum);
  const calc = (draw) => { let notE = 0, inE = 0;
    for (const s of st.substrata) { const w = s.census ? 1 : s.pool / s.n; for (const u of draw(s)) { if (covered(u)) inE += w * u.unit; else notE += w * u.unit; } }
    return { diff: nE + notE, sample: inE + notE, notE, cov: inE + notE ? inE / (inE + notE) : null }; };
  const point = calc((s) => s.units);
  const reps = [];
  for (let b = 0; b < B; b++) reps.push(calc((s) => { if (s.census) return s.units; const out = [];
    for (let i = 0; i < s.n; i++) { const j = Math.floor(rnd() * s.n); if (j < s.units.length) out.push(s.units[j]); } return out; }));
  return { nE, point, reps };
}
const ci = (v) => { v = v.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b); return [v[Math.floor(0.025 * v.length)], v[Math.floor(0.975 * v.length) - 1]]; };
const yearsAccel = (stock, rate, g) => Math.log(1 + (stock * g) / rate) / Math.log(1 + g);
function summarise(label, nE, pointDiff, repDiffs, untranslated, extra = {}) {
  const py = pointDiff / YEARS, pyCI = ci(repDiffs.map((d) => d / YEARS));
  return { label, E_events: nE, per_year: py, per_year_ci: pyCI, ci_width: pyCI[1] - pyCI[0], untranslated,
    years_to_finish: untranslated / py, years_to_finish_ci: [untranslated / pyCI[1], untranslated / pyCI[0]],
    scenario_g3: yearsAccel(untranslated, py, 0.03), scenario_g5: yearsAccel(untranslated, py, 0.05), ...extra };
}

// ---------- main ----------
const sets = Object.fromEntries(['latin', ...LANGS].map((s) => [s, loadSet(s)]));
const status = {};
for (const S of Object.values(sets)) {
  const c = (st) => S.rows.filter((r) => r.status === st).length;
  const conf = S.done.filter((r) => r.fin && translatedN(r.fin));
  status[S.set] = { drawn: S.blind.works.length, read: S.done.length, no_agy: c('no_agy'), unresolved: c('unresolved'),
    unresolved_keys: S.rows.filter((r) => r.status === 'unresolved').map((r) => r.w.key),
    well_posed: S.done.filter(wellPosed).length, agy_flagged: S.done.filter((r) => r.aFlag).length,
    agy_negatives: S.agyNeg, probed_negatives_read: S.probedNeg,
    confirmed_N_translated: conf.length, confirmed_N_agy_missed_probe: conf.filter((r) => !r.aFlag).length,
    confirmed_any_translated: S.done.filter((r) => r.fin?.translation_verdict === 'translated' && r.fin.origin !== 'X').length,
    opus_rejected_X: S.done.filter((r) => r.fin?.origin === 'X').length,
    recents: recentsOf(S) };
  if (S.full) Object.assign(status[S.set], { second_search: 'full (#1006): every agy negative read by Sonnet',
    sonnet_flagged_agy_negatives: S.done.filter((r) => !r.aFlag && r.sFlag).length,
    confirmed_N_translated_sonnet_only: conf.filter((r) => !r.aFlag).length,
    confirmed_N_translated_agy_only: conf.filter((r) => r.aFlag && !r.sFlag).length });
}

if (has('candidates')) {
  const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  for (const [set, st] of Object.entries(status)) for (const u of st.recents) {
    const sur = norm(u.author).split(/[ ,]+/).filter((x) => x.length > 3);
    const tw = norm(u.title).split(/\W+/).filter((x) => x.length > 5).slice(0, 4);
    const hits = E.filter((r) => (set === 'latin' ? r.stratum === 'latin' : r.stratum === 'vernacular')
      && (sur.some((s) => norm(r.orig_author).includes(s)) || tw.filter((t) => norm(`${r.orig_title} ${r.english_title}`).includes(t)).length >= 2));
    console.log(`${u.key} [${set}] ${u.author} — ${u.title} | ${u.year} ${String(u.first_english).slice(0, 100)}`);
    for (const h of hits.slice(0, 8)) console.log(`    ${h.id} counted=${h.counted} ${h.year} ${h.orig_author} — ${h.orig_title} | ${h.english_title}`);
  }
  process.exit(0);
}

// recapture-832: #787's strata with the new units
const R = JSON.parse(JSON.stringify(R787));
R.about = 'Sample recents for #832: #787\'s recapture with the 2,000 new Latin and 1,000 new non-issue vernacular works added. Latin: June 1,000 as a census (weight 1) + SRS of the other 164,481 window clusters. Vernacular: per language the non-issue substratum (#783 non-issue frame; n = #783 non-issue well-posed + #832 well-posed). in_E for new recents judged by hand against pace-enumeration-787.jsonl.';
const june = R787.strata.latin.substrata.flatMap((s) => s.units);
R.strata.latin.substrata = [
  { name: 'june_census', census: true, pool: JUNE_N, n: JUNE_N, units: june },
  { name: 'new_srs', pool: LATIN_REST, n: status.latin.read - status.latin.unresolved, units: status.latin.recents },
];
R.strata.vernacular.substrata = LANGS.map((l) => {
  const old = R787.strata.vernacular.substrata.find((s) => s.name === l);
  return { name: l, pool: NONISSUE_POOL[l], n: NONISSUE_N783[l] + status[l].well_posed, n_783: NONISSUE_N783[l], n_832: status[l].well_posed,
    units: [...old.units, ...status[l].recents] };
});
if (arg('recap-out')) fs.writeFileSync(arg('recap-out'), JSON.stringify(R, null, 1));

const out = { generated: new Date().toISOString().slice(0, 10), status, strata: {} };
for (const name of ['latin', 'vernacular', 'chinese']) {
  const unt = R787.strata[name].untranslated;
  const before = estimateReps(R787.strata[name], name, 787), after = estimateReps(R.strata[name], name, 832);
  const row = { before: summarise('#787', before.nE, before.point.diff, before.reps.map((r) => r.diff), unt),
    after: summarise('#832', after.nE, after.point.diff, after.reps.map((r) => r.diff), unt,
      { sample_not_in_E_per_year: after.point.notE / YEARS, coverage: after.point.cov }) };
  if (name === 'latin') {
    const wA = 700 / 2700, wB = 2000 / 2700;
    row.composite = summarise('composite', after.nE, wA * before.point.diff + wB * after.point.diff,
      before.reps.map((r, i) => wA * r.diff + wB * after.reps[i].diff), unt);
  }
  out.strata[name] = row;
}

// Renaissance-composed Latin translated share, window, n = 3,000 (June paper rows as census + new SRS)
{
  const results = JSON.parse(fs.readFileSync(path.join(EVAL, 'gap-validation-n250-results.json'), 'utf8'));
  const fa = new Map(rdl(path.join(EVAL, 'gap-validation-cluster-audit-flash-lite.jsonl')).filter((r) => !r.fail)
    .map((r) => [r.key, { k: 1 + (r.same_work_groups || []).length, m: Math.max(1, r.member_works || 1) }]));
  const juneRows = results.rows.filter((r) => r.consensus === true || r.consensus === false)
    .map((r) => ({ ren: r.era === 'renaissance_early_modern', tr: r.consensus, k: fa.get(r.key)?.k ?? 1, m: fa.get(r.key)?.m ?? 1 }));
  const newRows = sets.latin.done.filter(wellPosed).map((r) => ({
    ren: r.fin.composition_era === 'renaissance_early_modern',
    tr: r.fin.translation_verdict === 'translated' && r.fin.origin !== 'X', trN: translatedN(r.fin),
    k: AUDIT.get(r.w.key)?.k ?? 1, m: AUDIT.get(r.w.key)?.m ?? 1,
    ag: r.a?.translation_verdict === 'translated', so: r.s?.translation_verdict === 'translated' }));
  const wNew = LATIN_REST / newRows.length;
  const share = (J, Nw, trf) => { let rc = 0, rt = 0, wc = 0, wt = 0;
    for (const x of J) { if (x.ren) { rc += 1; wc += x.m / x.k; if (x.tr) { rt += 1; wt += 1 / x.k; } } }
    for (const x of Nw) { if (x.ren) { rc += wNew; wc += wNew * x.m / x.k; if (trf(x)) { rt += wNew; wt += wNew / x.k; } } }
    const o = { clusters: rt / rc, works: wt / wc, works_ren: wc, works_ren_untranslated: wc - wt };
    if (FULL && !J.length) { // Chapman on the new sample's Renaissance positives (agy vs Sonnet, Opus-confirmed)
      const P = Nw.filter((x) => x.ren && trf(x)), n1 = P.filter((x) => x.ag).length, n2 = P.filter((x) => x.so).length;
      const m = P.filter((x) => x.ag && x.so).length, Nhat = (n1 + 1) * (n2 + 1) / (m + 1) - 1, f = P.length ? Nhat / P.length : 1;
      Object.assign(o, { capture: { observed: P.length, agy: n1, sonnet: n2, both: m, Nhat, sens_agy: Nhat ? n1 / Nhat : null,
        sens_sonnet: Nhat ? n2 / Nhat : null, sens_union: Nhat ? P.length / Nhat : null },
        clusters_chapman: o.clusters * f, works_chapman: o.works * f, works_ren_untranslated_chapman: wc - wt * f });
    }
    return o; };
  const rnd = makeRng(3000);
  const rs = (a) => a.map(() => a[Math.floor(rnd() * a.length)]);
  const res = {};
  for (const [nm, trf] of [['any_origin', (x) => x.tr], ['origin_N', (x) => x.trN]]) {
    const p = share(juneRows, newRows, trf), reps = [];
    for (let b = 0; b < B; b++) reps.push(share(juneRows, rs(newRows), trf));
    const pNew = share([], newRows, trf), repsNew = [];
    for (let b = 0; b < B; b++) repsNew.push(share([], rs(newRows), trf));
    res[nm] = { n3000: { ...p, clusters_ci: ci(reps.map((r) => r.clusters)), works_ci: ci(reps.map((r) => r.works)) },
      new_only: { ...pNew, clusters_ci: ci(repsNew.map((r) => r.clusters)), works_ci: ci(repsNew.map((r) => r.works)),
        ...(FULL ? { clusters_chapman_ci: ci(repsNew.map((r) => r.clusters_chapman)), works_chapman_ci: ci(repsNew.map((r) => r.works_chapman)) } : {}) } };
  }
  out.ren_share = { june_n: juneRows.length, new_n: newRows.length, section5: { clusters: 0.0672, works: 0.0395 }, ...res };
}

const f0 = (x) => x == null ? '—' : Math.round(x).toLocaleString('en-US');
const f1 = (x) => x == null ? '—' : x.toFixed(1);
const pc = (x) => x == null ? '—' : (100 * x).toFixed(1) + '%';
for (const [s, st] of Object.entries(status)) console.log(`${s}: read ${st.read}/${st.drawn}, unresolved ${st.unresolved}, well-posed ${st.well_posed}, agy flagged ${st.agy_flagged}, probe ${st.probed_negatives_read}/${st.agy_negatives} agy negatives, confirmed N translated ${st.confirmed_N_translated} (agy missed ${st.confirmed_N_agy_missed_probe}), X ${st.opus_rejected_X}, recents ${st.recents.length} (${st.recents.map((u) => `${u.key}:${u.year}${u.in_E ? ':E' : ''}${u.probe_only ? ':probe' : ''}`).join(' ')})`);
console.log('\n| stratum | estimate | E works | per year [95%] | CI width | years to finish [95%] | +3%/yr | +5%/yr |\n|---|---|---|---|---|---|---|---|');
for (const [name, row] of Object.entries(out.strata)) for (const v of Object.values(row))
  console.log(`| ${name} | ${v.label} | ${v.E_events} | ${f1(v.per_year)} [${f1(v.per_year_ci[0])}–${f1(v.per_year_ci[1])}] | ${f1(v.ci_width)} | ${f0(v.years_to_finish)} [${f0(v.years_to_finish_ci[0])}–${f0(v.years_to_finish_ci[1])}] | ${f0(v.scenario_g3)} | ${f0(v.scenario_g5)} |`);
const rsh = out.ren_share;
console.log(`\nRenaissance-composed Latin, translated share (window; June ${rsh.june_n} + new ${rsh.new_n} well-posed; §5: clusters 6.7%, works 4.0%)`);
for (const nm of ['any_origin', 'origin_N']) for (const v of ['n3000', 'new_only']) { const x = rsh[nm][v];
  console.log(`  ${nm} ${v}: clusters ${pc(x.clusters)} [${pc(x.clusters_ci[0])}–${pc(x.clusters_ci[1])}], works ${pc(x.works)} [${pc(x.works_ci[0])}–${pc(x.works_ci[1])}], untranslated Renaissance works ${f0(x.works_ren_untranslated)}`);
  if (x.capture) console.log(`    Chapman: obs ${x.capture.observed} agy ${x.capture.agy} sonnet ${x.capture.sonnet} both ${x.capture.both} Nhat ${x.capture.Nhat.toFixed(1)} → clusters ${pc(x.clusters_chapman)} [${pc(x.clusters_chapman_ci[0])}–${pc(x.clusters_chapman_ci[1])}], works ${pc(x.works_chapman)} [${pc(x.works_chapman_ci[0])}–${pc(x.works_chapman_ci[1])}]`); }
if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify(out, null, 1));
