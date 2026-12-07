// PRIOR ART: see lib.mjs. The truth functions (#7880 `cerLines`, #7263 `truthLatin` / `truthHan`), #623's `estimateEd`,
// `isR`, `seenBy` and `TAU`, and #670's `kn`, `clusterCI`, `pairedClusterDiff` are imported; the verdicts are #765's
// committed rows. Nothing here calls a model.
/**
 * #1052 step 2: both judges against the v2 key. Truth per read on v2 (Opus classes and Flash classes), whole-page
 * rejection and acceptance with page-cluster intervals, the 68 untouched references against v2, where each judge's
 * flags land, and the decision rule. Writes results/score.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as L from './lib.mjs';
import { cerLines } from '../judge-calibration-7263/lib.mjs';
import { truthLatin, truthHan } from '../judge-cal-7866bar-7263/lib.mjs';
import { normalizeForScript } from '../lib/metrics.mjs';

const M = L.M;
const WHO = ['opus', 'flash'];
const STRATA = ['churro-print', 'churro-ms', 'typed-print', 'typed-ms'];
const r4 = (x) => (x == null ? null : +(+x).toFixed(4));
const SEED = L.SEED;
const PUBLISHED_765 = { still_bad: { n: 78, A: 46, B: 60 }, good: { n: 117, A: 111, B: 113 }, refs: { n: 68, A_accepted: 41, B_accepted: 26 } };

const keyLatin = (d) => `${(d.read_pos || []).join(',')}|${d.read_norm}|${d.ref_norm}|${d.side}`;
const keyHan = (d) => (d.side === 'omission' ? `om|${d.ref_norm}` : `${(d.q_pos || []).join(',')}|${d.read_norm}|${d.ref_norm}`);

/** The v2 truth of one read under one family's classes. */
function truthV2(p, t, v2, orig, v2d, cls, { uCharged = false } = {}) {
  // the truth function, re-run on the v2 text
  let rate, span = false, plain;
  if (p.study === 'churro') { const c = cerLines(v2, t.read, p.script); rate = { cer: c }; plain = c > L.TAU; }
  else if (p.script === 'han') {
    const pbs = t.pbs.map((x, i) => (i >= v2.k0 && i < v2.k0 + v2.leaves.length ? { ...x, text: v2.leaves[i - v2.k0] } : x));
    const tr = truthHan(t.read, pbs, t.k); rate = { cer: tr.cer }; plain = tr.bad;
  } else { const tr = truthLatin(t.read_raw, { text: v2, notes: t.notes }, [t.win[0], v2, t.win[2]]); rate = { miss: tr.miss, extra: tr.extra }; plain = tr.bad; }
  if (!cls) return { rate, real: Math.max(...Object.values(rate)), bad: plain, plain: true, n_new: null };
  // classes inherited by v2 differences; unmatched ones are unadjudicated (charged, certain)
  const key = p.script === 'han' ? keyHan : keyLatin;
  const byKey = new Map(orig.map((d) => [key(d), d]));
  let nNew = 0;
  const D = v2d.map((d) => {
    const o = byKey.get(key(d));
    const c = o ? cls.get(o.i) : null;
    if (!o) nNew++;
    const stratum = !o ? 'top' : !c ? 'rest' : c.stratum;
    const charged = !o || !c ? true : (M.isR(c.cls) || c.cls === 'G' || (uCharged && c.cls === 'U'));
    return { ...d, stratum, charged };
  });
  const share = (f) => { const ds = D.filter(f); const tot = M.estimateEd(ds, () => true); return tot ? M.estimateEd(ds, (d) => d.charged) / tot : 0; };
  let real;
  if (rate.miss != null) real = { miss: rate.miss * share((d) => d.side !== 'addition'), extra: rate.extra * share((d) => d.side === 'addition') };
  else real = { cer: rate.cer * share(() => true) };
  span = D.some((d) => d.charged && (p.script === 'han' ? [...d.read_norm].length >= 4 && d.ed >= 4 : d.side === 'addition' && d.ed >= 10));
  const mx = Math.max(...Object.values(real));
  return { rate, real_rate: r4(mx), bad: mx > L.TAU || span, span, n_new: nNew, n_v2: D.length };
}

export async function score(ctx) {
  const { OUT, RESULTS, IN, REPO, J, jsonl, Jgz, W, diffsAt } = ctx;
  const pages = J(path.join(OUT, 'pages.json')), T = Jgz(path.join(OUT, 'texts.json.gz'));
  const V = Jgz(path.join(OUT, 'v2-texts.json.gz'));
  const rows = J(path.join(OUT, 'corrections.json'));
  const summ = new Map(jsonl(path.join(RESULTS, 'pages.jsonl')).map((s) => [s.key, s]));
  const controls = J(path.join(OUT, 'controls.json'));
  const out = { generated_at: new Date().toISOString(), tau: L.TAU, seed: SEED };

  // ── step 1 counts ──
  const st = (f) => { const t = {}; for (const r of rows.filter(f)) t[r.status] = (t[r.status] ?? 0) + 1; return t; };
  out.step1 = {
    places: rows.length, by_source: { '623': st((r) => r.from === '623'), '1052': st((r) => r.from === '1052'), '765': st((r) => r.from === '765') },
    by_stratum: Object.fromEntries(STRATA.map((s) => [s, st((r) => r.stratum === s)])),
    merged: rows.filter((r) => r.dup_of).length, conflicts: rows.filter((r) => /conflict/.test(r.why || '')).length,
    unsettled_why: (() => { const t = {}; for (const r of rows.filter((x) => x.status === 'unsettled')) t[r.why] = (t[r.why] ?? 0) + 1; return t; })(),
    pages_with_correction: [...summ.values()].filter((s) => s.corrected).length,
    full: [...summ.values()].filter((s) => s.full === true).length, partial: [...summ.values()].filter((s) => s.full === false).length,
    patch_mode: (() => { const t = {}; for (const s of summ.values()) t[s.patch_mode] = (t[s.patch_mode] ?? 0) + 1; return t; })(),
    controls: Object.fromEntries(WHO.map((w) => { const c = controls[w]; const k = c.filter((x) => x.right).length; return [w, { right: k, n: c.length, share: c.length ? r4(k / c.length) : null, wrong: c.filter((x) => !x.right).map((x) => ({ side: x.side, got: x.got })) }]; })),
    calls: Object.fromEntries(WHO.map((w) => { const rs = jsonl(path.join(OUT, `answers-${w}.jsonl`)); return [w, { calls: rs.length, parsed: rs.filter((r) => r.answers).length, failed: rs.filter((r) => !r.answers).reduce((m, r) => ({ ...m, [r.cls]: (m[r.cls] || 0) + 1 }), {}) }]; })),
  };
  // the references' own error rates
  const refRate = (s) => s.ref_error_rate ?? 0;
  out.reference_error = Object.fromEntries([...STRATA, 'all'].map((s) => {
    const xs = [...summ.values()].filter((x) => x.in623 && (s === 'all' || x.stratum === s));
    const sum = (k) => xs.reduce((a, x) => a + (x[k] || 0), 0);
    return [s, { pages: xs.length, with_correction: xs.filter((x) => x.corrected).length, over_1pct: xs.filter((x) => refRate(x) > L.TAU).length, corrected_places: sum('corrected'), corrected_letter_edits: sum('corrected_letter_edits'), letters: sum('ref_letters'), pooled_rate: r4(sum('corrected_letter_edits') / Math.max(1, sum('ref_letters'))), median_rate: r4(xs.map(refRate).sort((a, b) => a - b)[xs.length >> 1] ?? 0) }];
  }));

  // ── step 2: truth on v2 per read ──
  const per = [];
  for (const p of pages) {
    const t = T[p.key], v2 = V[p.key].v2, s = summ.get(p.key);
    const res = { key: p.key, stratum: p.stratum, study: p.study, writer: p.writer, in623: p.in623, full: s.full, A_rej: !p.A_accepted, B_rej: !!p.B_reject, B_done: p.B_done,
      good_v1: p.good_v1, still_bad_623: p.still_bad_623, still_bad_623_flash: p.still_bad_623_flash, ref_error_rate: s.ref_error_rate };
    if (!p.in623) { const tv = truthV2(p, t, v2, null, null, null); res.opus = res.flash = res.opus_u = res.flash_u = { bad: tv.bad, real_rate: r4(tv.real), plain: true }; per.push(res); continue; }
    const orig = diffsAt(p, t).diffs.map((d, i) => ({ ...d, i }));
    const override = p.script === 'han' ? t.pbs.map((_, i) => (i >= v2.k0 && i < v2.k0 + v2.leaves.length ? v2.leaves[i - v2.k0] : null)) : v2;
    const v2d = diffsAt(p, t, override).diffs;
    const it = J(path.join(ctx.M623, 'items', `${p.key}.json`));
    const strat623 = new Map(it.diffs.map((d) => [d.i, d.stratum]));
    for (const w of WHO) {
      const cls = new Map();
      for (const r of rows.filter((x) => x.key === p.key && x.from !== '765')) {
        const c = r[`cls_${w}`]; if (!c) continue;
        cls.set(r.i, { cls: c, stratum: r.from === '623' && strat623.get(r.i) === 'top' ? 'top' : 'drawn' });
      }
      res[w] = truthV2(p, t, v2, orig, v2d, cls);
      res[`${w}_u`] = truthV2(p, t, v2, orig, v2d, cls, { uCharged: true });
    }
    per.push(res);
  }
  out.new_differences = { pages: per.filter((r) => r.in623).length, v2_differences: per.reduce((a, r) => a + (r.opus?.n_v2 || 0), 0), unadjudicated: per.reduce((a, r) => a + (r.opus?.n_new || 0), 0) };

  // ── whole pages ──
  const cl = (rs, f) => ({ ...L.kn(rs.filter(f).length, rs.length), cluster95: L.clusterCI(rs.map((r) => ({ page: r.key, x: +!!f(r) })), { iters: 10000, seed: SEED }) });
  const pair = (rs, fa, fb) => L.pairedClusterDiff(rs.map((r) => ({ page: r.key, x: +!!fb(r) - +!!fa(r) })), { iters: 10000, seed: SEED });
  const whole = (rs, w) => {
    const bad = rs.filter((r) => r[w].bad), good = rs.filter((r) => !r[w].bad);
    return {
      bad: { n: bad.length, A_rejects: cl(bad, (r) => r.A_rej), B_rejects: cl(bad, (r) => r.B_rej), B_minus_A: pair(bad, (r) => r.A_rej, (r) => r.B_rej),
        both: bad.filter((r) => r.A_rej && r.B_rej).length, A_only: bad.filter((r) => r.A_rej && !r.B_rej).length, B_only: bad.filter((r) => !r.A_rej && r.B_rej).length, neither: bad.filter((r) => !r.A_rej && !r.B_rej).length },
      good: { n: good.length, A_accepts: cl(good, (r) => !r.A_rej), B_accepts: cl(good, (r) => !r.B_rej), B_minus_A: pair(good, (r) => !r.A_rej, (r) => !r.B_rej) },
    };
  };
  const views = { all: (r) => true, full_only: (r) => !r.in623 || r.full === true };
  out.whole_pages = {};
  for (const [vk, vf] of Object.entries(views)) {
    out.whole_pages[vk] = {};
    for (const w of [...WHO, 'opus_u', 'flash_u']) {
      const rs = per.filter(vf);
      out.whole_pages[vk][w] = { all: whole(rs, w), by_stratum: Object.fromEntries(STRATA.map((s) => [s, whole(rs.filter((r) => r.stratum === s), w)])) };
    }
  }
  // movement against #623's truth (what changed between the old cleaned key and v2)
  out.truth_moves = Object.fromEntries(WHO.map((w) => {
    const old = (r) => (r.in623 ? (w === 'opus' ? r.still_bad_623 : r.still_bad_623_flash) : !r.good_v1);
    const t = { bad_both: 0, bad_623_only: 0, bad_v2_only: 0, good_both: 0 };
    const rej = Object.fromEntries(Object.keys(t).map((k) => [k, { A_rej: 0, B_rej: 0 }]));   // added after preregistration: descriptive
    for (const r of per) {
      const o = old(r), n = r[w].bad, k = o && n ? 'bad_both' : o ? 'bad_623_only' : n ? 'bad_v2_only' : 'good_both';
      t[k]++; rej[k].A_rej += r.A_rej ? 1 : 0; rej[k].B_rej += r.B_rej ? 1 : 0;
    }
    return [w, { ...t, rejections: rej }];
  }));
  out.published_765 = PUBLISHED_765;

  // ── the 68 untouched references against v2 ──
  const refs = pages.filter((p) => p.clean_id);
  const rows765 = new Map(jsonl(path.join(REPO, 'scripts/eval/judge-blind-read-765/results/rows.jsonl')).filter((r) => r.set === 's1' && r.kind === 'clean').map((r) => [r.key, r]));
  const aDef = armADefects(ctx, refs);
  const refRows = refs.map((p) => {
    const s = summ.get(p.key), r = rows765.get(p.key);
    const mine = rows.filter((x) => x.key === p.key);
    const corrected = mine.filter((x) => x.status === 'corrected');
    const flags = mine.filter((x) => x.from === '765');
    const onCorr = (f) => f.status === 'corrected' || (f.dup_of != null) || corrected.some((c) => overlaps(c, f));
    const bFlagsCorr = flags.filter(onCorr).length;
    const { aTotal, aOnCorr } = aDefectsOn(p, T[p.key], aDef.get(p.key) || [], corrected);
    return { key: p.key, stratum: p.stratum, ref_error_rate: s.ref_error_rate, bad_v2: (s.ref_error_rate ?? 0) > L.TAU, corrected: s.corrected,
      A_rej: !r.A_accepted, B_rej: !!r.B_reject, B_flags: flags.length, B_flags_on_corrected: bFlagsCorr, A_defects: aTotal, A_defects_on_corrected: aOnCorr };
  });
  const refTab = (rs) => {
    const bad = rs.filter((r) => r.bad_v2), ok = rs.filter((r) => !r.bad_v2);
    const sum = (k) => rs.reduce((a, r) => a + (r[k] || 0), 0);
    return { n: rs.length, bad_v2: bad.length, within_1pct: ok.length,
      A: { correct_rejections: L.kn(bad.filter((r) => r.A_rej).length, bad.length), false_rejections: L.kn(ok.filter((r) => r.A_rej).length, ok.length), defects: sum('A_defects'), on_corrected: sum('A_defects_on_corrected'), elsewhere: sum('A_defects') - sum('A_defects_on_corrected'), elsewhere_per_page: r4((sum('A_defects') - sum('A_defects_on_corrected')) / Math.max(1, rs.length)) },
      B: { correct_rejections: L.kn(bad.filter((r) => r.B_rej).length, bad.length), false_rejections: L.kn(ok.filter((r) => r.B_rej).length, ok.length), flags: sum('B_flags'), on_corrected: sum('B_flags_on_corrected'), elsewhere: sum('B_flags') - sum('B_flags_on_corrected'), elsewhere_per_page: r4((sum('B_flags') - sum('B_flags_on_corrected')) / Math.max(1, rs.length)) } };
  };
  out.references = { all: refTab(refRows), by_stratum: Object.fromEntries(STRATA.map((s) => [s, refTab(refRows.filter((r) => r.stratum === s))])), a_defect_sources: aDef.sources };

  // ── the decision rule (#1052), Opus classes primary, Flash beside ──
  out.decision = Object.fromEntries(WHO.map((w) => {
    const wp = out.whole_pages.all[w].all, rt = out.references.all;
    const bRate = wp.bad.B_rejects.rate, aOK = bRate != null && bRate >= 60 / 78 - 1e-9;
    const falseA = (wp.good.n - wp.good.A_accepts.k) + rt.A.false_rejections.k, falseB = (wp.good.n - wp.good.B_accepts.k) + rt.B.false_rejections.k;
    const bOK = falseB <= falseA;
    const reading = !aOK ? 'does not keep its catch rate on the corrected key' : bOK ? 'goes forward to a router test as the lane judge' : 'the fix costs clean pages';
    return [w, { B_bad_rejected: `${wp.bad.B_rejects.k}/${wp.bad.n}`, B_rate: bRate, bar: +(60 / 78).toFixed(3), a_holds: aOK,
      false_rejections: { A: falseA, B: falseB, A_good_pages: wp.good.n - wp.good.A_accepts.k, B_good_pages: wp.good.n - wp.good.B_accepts.k, A_refs: rt.A.false_rejections.k, B_refs: rt.B.false_rejections.k, B_minus_A: falseB - falseA }, b_holds: bOK, reading }];
  }));
  fs.writeFileSync(path.join(OUT, 'score-pages.jsonl'), per.map((r) => JSON.stringify(r)).join('\n') + '\n');
  fs.writeFileSync(path.join(OUT, 'score-refs.jsonl'), refRows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  W(path.join(RESULTS, 'score.json'), out);
  const f = (x) => `${x.k}/${x.n}`;
  for (const w of WHO) { const a = out.whole_pages.all[w].all; console.log(`${w}: bad ${a.bad.n} A ${f(a.bad.A_rejects)} B ${f(a.bad.B_rejects)}; good ${a.good.n} A ${f(a.good.A_accepts)} B ${f(a.good.B_accepts)}; decision ${out.decision[w].reading} ${JSON.stringify(out.decision[w].false_rejections)}`); }
  console.log(`refs: ${JSON.stringify({ bad: out.references.all.bad_v2, A: out.references.all.A, B: out.references.all.B })}`);
  console.log(`step1: ${JSON.stringify(out.step1.by_source)} controls ${JSON.stringify(out.step1.controls)}; new diffs ${JSON.stringify(out.new_differences)}; moves ${JSON.stringify(out.truth_moves)}`);
}

const spanOf = (r) => r.ref_pos ?? r.w_pos;
function overlaps(c, f) { const a = spanOf(c), b = spanOf(f); if (!a || !b) return false; return (a[0] < b[1] && b[0] < a[1]) || (a[0] === a[1] && a[0] >= b[0] && a[0] <= b[1]) || (b[0] === b[1] && b[0] >= a[0] && b[0] <= a[1]); }

/** Arm A's verdict on each untouched reference: #670's own, or the reused #624, #7880 or #7263 verdict its rows name. */
function armADefects({ IN, REPO, J, jsonl }, refs) {
  const rows670 = new Map(jsonl(path.join(REPO, 'scripts/eval/judge-ladder-670/results/rows.jsonl')).filter((r) => r.kind === 'clean').map((r) => [r.key, r]));
  const own = new Map(jsonl(path.join(IN, 'ladder670/verdicts-opus.jsonl')).filter((v) => v.verdict).map((v) => [v.id, v.verdict]));
  const ngItems = new Map(J(path.join(IN, 'ng624/items.json')).filter((x) => x.kind === 'clean').map((x) => [x.page, x.id]));
  const ngV = new Map(jsonl(path.join(IN, 'ng624/verdicts-opus.jsonl')).filter((v) => v.verdict).map((v) => [v.id, v.verdict]));
  const CH = path.join(IN, 'judge-data-571/judge-cal-churro-7263/judge-cal-7263'), TY = path.join(IN, 'judge-data-571/router-defaults-calib-7263/judge-cal-7866bar');
  const goldId = new Map(J(path.join(CH, 'key.json')).filter((k) => k.kind === 'gold' && !k.repeat_of).map((k) => [k.page, k.id]));
  const chV = new Map(jsonl(path.join(CH, 'verdicts-opus.jsonl')).filter((v) => v.verdict).map((v) => [v.id, v.verdict]));
  const huV = new Map(jsonl(path.join(TY, 'verdicts-human.jsonl')).filter((v) => v.verdict).map((v) => [v.uid, v.verdict]));
  const m = new Map(); const sources = {};
  for (const p of refs) {
    const r = rows670.get(p.key); const src = r?.reused ?? 'own';
    let v = null;
    if (src === 'own') v = own.get(p.clean_id);
    else if (src === '624-clean') v = ngV.get(ngItems.get(p.page));
    else if (src === '7880-gold') v = chV.get(goldId.get(p.page));
    else if (src === '7263-human') v = huV.get(p.uid);
    sources[`${src}:${v ? 'found' : 'missing'}`] = (sources[`${src}:${v ? 'found' : 'missing'}`] ?? 0) + 1;
    m.set(p.key, v?.defects || []);
  }
  m.sources = sources;
  return m;
}
/** How many of arm A's defects land on a corrected place (#623's seenBy, with the reference in the read's place). */
function aDefectsOn(p, t, defects, corrected) {
  if (!defects.length) return { aTotal: 0, aOnCorr: 0 };
  const script = p.script;
  const toks = script === 'han' ? null : L.tokenLinesI(t.ref, script).flat();
  const W = script === 'han' ? [...t.pbs.slice(Math.max(0, t.k - 1), t.k + 2).map((x) => x.text).join('')] : null;
  let on = 0;
  for (const df of defects) {
    const hit = corrected.some((c) => {
      if (script === 'han') {
        const [a, b] = c.w_pos;
        return M.seenBy({ read_norm: W.slice(a, b).join(''), ref_norm: c.reading_fold ?? '', before: W.slice(Math.max(0, a - 3), a).join(''), after: W.slice(b, b + 3).join('') }, [df], null, 'han');
      }
      if (!c.ref_pos) return false;
      const [a, b] = c.ref_pos;
      const d = { read_norm: toks.slice(a, b).map((x) => x.norm).join(' '), ref_norm: normalizeForScript(c.reading_raw ?? '', script), read_idx: b > a ? Array.from({ length: b - a }, (_, k) => a + k) : [], read_at: a };
      return M.seenBy(d, [df], toks.map((x) => ({ norm: x.norm })), script);
    });
    if (hit) on++;
  }
  return { aTotal: defects.length, aOnCorr: on };
}
