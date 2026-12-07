// PRIOR ART: see lib.mjs (classOf, estimate rules, seenBy) and the preregistration in
// scripts/eval/experiments/2026-11-20-judge-misses-by-kind-623.md. lib/agreement-stats.mjs (wilson, judgeReliability)
// and lib/paired-stats.mjs (makeRng) are imported; nothing here calls a model.
/**
 * Score stage of run.mjs (#623): classes per difference under each adjudicator, controls, per-page real error rate,
 * still bad, dominant class, the re-scored catch rate, seen / not seen, edit distance of the real misreads, agreement.
 * Committed: results/differences.jsonl (no text for CHURRO pages), results/pages.jsonl, results/score.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as L from './lib.mjs';
import { normalizeForScript } from '../lib/metrics.mjs';
import { wilson, judgeReliability } from '../lib/agreement-stats.mjs';
import { makeRng } from '../lib/paired-stats.mjs';

const jsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const r4 = (x) => (x == null ? null : +x.toFixed(4));
const WHO = ['opus', 'flash'];
const CLASSES = ['R1', 'R2', 'R3', 'R4', 'C', 'G', 'U'];
const STRATA = ['churro-print', 'churro-ms', 'churro', 'typed-print', 'typed-ms'];
const inStratum = (p, s) => (s === 'churro' ? p.study === 'churro' : p.stratum === s);
const PUBLISHED = { churro: '30/73', 'typed-print': '8/19', 'typed-ms': '14/31' };

export async function score({ OUT, RESULTS }) {
  const REPO = path.resolve(RESULTS, '../../../..');
  const { pages } = J(path.join(RESULTS, 'frame.json'));
  const ans = {};
  for (const w of WHO) { ans[w] = new Map(); for (const r of jsonl(path.join(OUT, `answers-${w}.jsonl`))) if (r.answers) ans[w].set(r.key, r); }
  const tyTruth = new Map(jsonl(path.join(REPO, 'scripts/eval/judge-cal-7866bar-7263/results/truth.jsonl')).map((t) => [t.uid, t]));
  // the judge's raw verdicts, with quotes (job data, read only)
  const chV = new Map(); for (const v of jsonl('/root/jobs/judge-data-571/judge-cal-churro-7263/judge-cal-7263/verdicts-opus.jsonl')) if (v.verdict) chV.set(v.id, v.verdict);
  const tyV = new Map(); for (const v of jsonl('/root/jobs/judge-data-571/router-defaults-calib-7263/judge-cal-7866bar/verdicts.jsonl')) if (v.set === 'item' && v.verdict) tyV.set(v.uid, v.verdict);
  const badRef7263 = new Set(jsonl(path.join(REPO, 'scripts/eval/judge-cal-7866bar-7263/results/adjudications.jsonl')).filter((a) => a.points.some((p) => p.verdict === 'typed_wrong')).map((a) => a.uid));

  const diffRows = [], pageRows = [], controls = { opus: [], flash: [] };
  for (const p of pages) {
    const it = J(path.join(OUT, 'items', `${p.key}.json`));
    const byI = new Map(it.diffs.map((d) => [d.i, d]));
    const asked = it.asked_items;
    const cls = {};
    for (const w of WHO) {
      const a = ans[w].get(p.key)?.answers;
      cls[w] = a ? asked.map((d, j) => L.classOf({ ...d, script: p.script }, a[j], d.read_is)) : null;
    }
    // controls
    asked.forEach((d, j) => {
      if (!d.control) return;
      for (const w of WHO) if (cls[w]) controls[w].push({ key: p.key, side: d.control.side, expect: d.control.expect, got: cls[w][j], right: d.control.expect === 'G' ? cls[w][j] === 'G' : L.isR(cls[w][j]) });
    });
    // per adjudicator: classes on the full diff list (asked ones), estimates
    const verdict = p.study === 'churro' ? chV.get(p.id) : tyV.get(p.uid);
    const per = {};
    for (const w of WHO) {
      if (!cls[w]) { per[w] = null; continue; }
      const a = ans[w].get(p.key).answers;
      const D = it.diffs.map((d) => ({ ...d }));
      asked.forEach((d, j) => { if (d.control) return; const x = D.find((y) => y.i === d.i); x.cls = cls[w][j]; x.ans = a[j]; });
      const share = (filter, isC) => {
        const ds = D.filter(filter);
        const tot = L.estimateEd(ds, () => true);
        return tot ? L.estimateEd(ds, (d) => isC(d.cls)) / tot : 0;
      };
      const isRstrict = (c) => L.isR(c), isRU = (c) => L.isR(c) || c === 'U';
      let rate, rateU;
      if (p.study === 'typed' && p.script === 'latin') {
        const t = tyTruth.get(p.uid);
        const ln = (d) => d.side !== 'addition', ad = (d) => d.side === 'addition';
        rate = { miss: t.miss * share(ln, isRstrict), extra: t.extra * share(ad, isRstrict) };
        rateU = { miss: t.miss * share(ln, isRU), extra: t.extra * share(ad, isRU) };
      } else {
        rate = { cer: p.cer * share(() => true, isRstrict) }; rateU = { cer: p.cer * share(() => true, isRU) };
      }
      const span = D.some((d) => (p.script === 'han' ? L.isR(d.cls) && [...d.read_norm].length >= 4 && d.ed >= 4 : d.cls === 'R4' && d.side === 'addition' && d.ed >= 10));
      const max = (r) => Math.max(...Object.values(r));
      const askedD = D.filter((d) => d.cls);
      const edBy = Object.fromEntries(CLASSES.map((c) => [c, askedD.filter((d) => d.cls === c).reduce((s, d) => s + d.ed, 0)]));
      const dominant = Object.entries(edBy).sort((x, y) => y[1] - x[1])[0][0];
      const domGroup = (() => { const g = { R: ['R1', 'R2', 'R3', 'R4'], C: ['C'], G: ['G'], U: ['U'] }; return Object.entries(g).map(([k, cs]) => [k, cs.reduce((s, c) => s + edBy[c], 0)]).sort((x, y) => y[1] - x[1])[0][0]; })();
      per[w] = { rate: Object.fromEntries(Object.entries(rate).map(([k, v]) => [k, r4(v)])), rate_u: Object.fromEntries(Object.entries(rateU).map(([k, v]) => [k, r4(v)])), real_rate: r4(max(rate)),
        still_bad: max(rate) > L.TAU || span, still_bad_u: max(rateU) > L.TAU || span, span, dominant, dominant_group: domGroup, ed_by_class: edBy };
      // difference rows (asked, not controls)
      if (w === 'opus') {
        for (const d of askedD) {
          const printed = d.ans.prints === 'other' ? (p.script === 'han' ? L.foldHan(d.ans.printed || '') : normalizeForScript(d.ans.printed || '', p.script)) : d.ref_norm;
          const edPrint = ['R1', 'R2'].includes(d.cls) ? L.levenshtein(d.read_norm.replace(/ /g, ''), String(printed).replace(/ /g, '')) : null;
          const seen = L.isR(d.cls) && verdict ? L.seenBy(d, verdict.defects, (it.read_tokens || []).map((norm) => ({ norm })), p.script) : null;
          diffRows.push({ key: p.key, study: p.study, stratum: p.stratum, group: p.group, i: d.i, side: d.side, sample: d.stratum, at: d.at, ed: d.ed, cls_opus: d.cls, ed_print: edPrint, seen,
            misleads: d.ans.misleads, wrong_is_word: d.ans.wrong_is_word, y: d.ans.y,
            ...(p.study === 'typed' ? { read: d.read_raw, ref: d.ref_raw, printed: d.ans.printed, note: d.ans.note } : {}) });
        }
      }
    }
    // the second adjudicator's class on each difference row
    if (per.flash) {
      const a = ans.flash.get(p.key).answers;
      asked.forEach((d, j) => { if (d.control) return; const row = diffRows.find((r) => r.key === p.key && r.i === d.i); if (row) { row.cls_flash = cls.flash[j]; row.flash_prints = a[j].prints; } });
    }
    pageRows.push({ key: p.key, study: p.study, stratum: p.stratum, sub: p.sub, group: p.group, judge_caught: p.judge_caught, cer_truth: r4(p.cer), n_diffs: it.n_diffs, n_asked: it.n_asked, sampled: it.n_diffs > it.n_asked - (it.control ? 1 : 0),
      bad_ref_7263: p.study === 'typed' ? badRef7263.has(p.uid) : undefined, opus: per.opus, flash: per.flash, ...(p.study === 'typed' ? { book_id: p.book_id, page_id: p.page_id } : {}) });
  }

  // ── tables ──
  const out = { generated_at: new Date().toISOString(), tau: L.TAU, pages: pageRows.length, answered: Object.fromEntries(WHO.map((w) => [w, pageRows.filter((p) => p[w]).length])) };
  out.calls = Object.fromEntries(WHO.map((w) => { const rs = jsonl(path.join(OUT, `answers-${w}.jsonl`)); return [w, { calls: rs.length, parsed: rs.filter((r) => r.answers).length, failed: Object.entries(rs.filter((r) => !r.answers).reduce((m, r) => ({ ...m, [r.cls]: (m[r.cls] || 0) + 1 }), {})) }]; }));
  out.controls = Object.fromEntries(WHO.map((w) => { const c = controls[w]; const k = c.filter((x) => x.right).length; return [w, { right: k, n: c.length, share: c.length ? r4(k / c.length) : null, ref_altered: `${c.filter((x) => x.side === 'ref' && x.right).length}/${c.filter((x) => x.side === 'ref').length}`, read_altered: `${c.filter((x) => x.side === 'read' && x.right).length}/${c.filter((x) => x.side === 'read').length}`, wrong: c.filter((x) => !x.right).map((x) => ({ key: x.key.startsWith('ch-') ? 'churro' : x.key, side: x.side, got: x.got })) }]; }));
  // 1. misses by dominant class
  out.misses_by_dominant = {};
  for (const w of WHO) {
    out.misses_by_dominant[w] = {};
    for (const s of STRATA) for (const g of ['miss', 'caught']) {
      const ps = pageRows.filter((p) => inStratum(p, s) && p.group === g && p[w]);
      out.misses_by_dominant[w][`${s}/${g}`] = { n: ps.length, ...Object.fromEntries(['R', 'C', 'G', 'U'].map((c) => [c, ps.filter((p) => p[w].dominant_group === c).length])),
        by_class: Object.fromEntries(CLASSES.map((c) => [c, ps.filter((p) => p[w].dominant === c).length])), still_bad: ps.filter((p) => p[w].still_bad).length };
    }
  }
  // differences by class (counts and letter-edit share), asked differences
  out.differences_by_class = {};
  for (const s of STRATA) for (const g of ['miss', 'caught']) {
    const ds = diffRows.filter((d) => inStratum(d, s) && d.group === g);
    const tot = ds.reduce((a, d) => a + d.ed, 0);
    out.differences_by_class[`${s}/${g}`] = { n: ds.length, ...Object.fromEntries(CLASSES.map((c) => { const x = ds.filter((d) => d.cls_opus === c); return [c, { n: x.length, ed_share: tot ? r4(x.reduce((a, d) => a + d.ed, 0) / tot) : 0 }]; })) };
  }
  // 2. re-scored catch rate
  out.catch_rescored = {};
  for (const w of WHO) {
    out.catch_rescored[w] = {};
    for (const s of ['churro', 'churro-print', 'churro-ms', 'typed-print', 'typed-ms']) {
      const ps = pageRows.filter((p) => inStratum(p, s) && p[w]);
      const bad = ps.filter((p) => p[w].still_bad), k = bad.filter((p) => p.judge_caught).length;
      const badU = ps.filter((p) => p[w].still_bad_u), kU = badU.filter((p) => p.judge_caught).length;
      const all = pageRows.filter((p) => inStratum(p, s));
      out.catch_rescored[w][s] = { published: PUBLISHED[s] ?? `${all.filter((p) => p.judge_caught).length}/${all.length}`, pages_with_reply: ps.length,
        rescored: `${k}/${bad.length}`, share: bad.length ? r4(k / bad.length) : null, ci95: wilson(k, bad.length).map(r4),
        u_as_real: `${kU}/${badU.length}`, u_share: badU.length ? r4(kU / badU.length) : null, u_ci95: wilson(kU, badU.length).map(r4),
        no_longer_bad: { missed: ps.filter((p) => !p[w].still_bad && p.group === 'miss').length, caught: ps.filter((p) => !p[w].still_bad && p.group === 'caught').length } };
    }
  }
  // 3. seen and passed vs not seen, R differences on missed pages (Opus classes)
  out.seen = {};
  for (const s of ['churro', 'typed-print', 'typed-ms']) {
    const ds = diffRows.filter((d) => inStratum(d, s) && d.group === 'miss' && L.isR(d.cls_opus));
    const pagesWithSeen = new Set(ds.filter((d) => d.seen).map((d) => d.key)), pagesR = new Set(ds.map((d) => d.key));
    out.seen[s] = { r_differences: ds.length, seen_and_passed: ds.filter((d) => d.seen).length, not_seen: ds.filter((d) => !d.seen).length,
      pages_with_r: pagesR.size, pages_with_some_seen: pagesWithSeen.size,
      by_class: Object.fromEntries(['R1', 'R2', 'R3', 'R4'].map((c) => [c, `${ds.filter((d) => d.cls_opus === c && d.seen).length}/${ds.filter((d) => d.cls_opus === c).length}`])) };
  }
  // 4. edit distance of R1/R2 to the print, missed vs caught pages
  out.distance = {};
  for (const s of ['churro', 'typed-print', 'typed-ms', 'all']) {
    const ds = diffRows.filter((d) => (s === 'all' || inStratum(d, s)) && d.ed_print != null);
    const part = (g) => ds.filter((d) => d.group === g);
    const sm = (xs) => { const v = xs.map((d) => d.ed_print).sort((a, b) => a - b); return { n: v.length, median: v.length ? v[Math.floor((v.length - 1) / 2)] : null, le2: v.length ? r4(v.filter((x) => x <= 2).length / v.length) : null, eq1: v.filter((x) => x === 1).length }; };
    const m = part('miss'), c = part('caught');
    // page-cluster bootstrap of the difference in the share at distance <= 2
    const byPage = (xs) => { const g = new Map(); for (const d of xs) { if (!g.has(d.key)) g.set(d.key, []); g.get(d.key).push(d.ed_print); } return [...g.values()]; };
    const pm = byPage(m), pc = byPage(c), rng = makeRng(L.SEED), xs = [];
    const sh = (gs) => { const v = gs.flat(); return v.length ? v.filter((x) => x <= 2).length / v.length : NaN; };
    for (let t = 0; t < 2000 && pm.length && pc.length; t++) { const a = pm.map(() => pm[Math.floor(rng() * pm.length)]), b = pc.map(() => pc[Math.floor(rng() * pc.length)]); const d = sh(a) - sh(b); if (Number.isFinite(d)) xs.push(d); }
    xs.sort((a, b) => a - b);
    out.distance[s] = { missed: sm(m), caught: sm(c), diff_le2: m.length && c.length ? r4(sm(m).le2 - sm(c).le2) : null, diff_le2_ci95: xs.length ? [r4(xs[Math.floor(0.025 * xs.length)]), r4(xs[Math.floor(0.975 * xs.length)])] : null };
  }
  // 5. agreement between adjudicators, per difference
  const both = diffRows.filter((d) => d.cls_opus && d.cls_flash);
  const grp = (c) => (L.isR(c) ? 'R' : c);
  out.agreement = { n: both.length, exact: r4(both.filter((d) => d.cls_opus === d.cls_flash).length / (both.length || 1)), grouped: r4(both.filter((d) => grp(d.cls_opus) === grp(d.cls_flash)).length / (both.length || 1)),
    alpha_exact: judgeReliability(both.map((d) => ({ cluster: d.key, values: [d.cls_opus, d.cls_flash] })), { rng: makeRng(L.SEED) }),
    alpha_grouped: judgeReliability(both.map((d) => ({ cluster: d.key, values: [grp(d.cls_opus), grp(d.cls_flash)] })), { rng: makeRng(L.SEED + 1) }),
    per_opus_class: Object.fromEntries(CLASSES.map((c) => { const x = both.filter((d) => d.cls_opus === c); return [c, { n: x.length, flash_same: x.filter((d) => d.cls_flash === c).length, flash_same_group: x.filter((d) => grp(d.cls_flash) === grp(c)).length, flash_gave: Object.fromEntries(CLASSES.map((k) => [k, x.filter((d) => d.cls_flash === k).length]).filter(([, v]) => v)) }]; })),
    by_stratum: Object.fromEntries(['churro', 'typed-print', 'typed-ms'].map((s) => { const x = both.filter((d) => inStratum(d, s)); return [s, { n: x.length, grouped: r4(x.filter((d) => grp(d.cls_opus) === grp(d.cls_flash)).length / (x.length || 1)) }]; })) };
  out.page_agreement = { n: pageRows.filter((p) => p.opus && p.flash).length, still_bad_same: pageRows.filter((p) => p.opus && p.flash && p.opus.still_bad === p.flash.still_bad).length };
  // cross-check: #7263's 11 print pages with an upheld reference error
  out.cross_check_7263 = pageRows.filter((p) => p.bad_ref_7263 && p.opus).map((p) => ({ key: p.key, group: p.group, dominant: p.opus.dominant_group, g_share: r4(p.opus.ed_by_class.G / (Object.values(p.opus.ed_by_class).reduce((a, b) => a + b, 0) || 1)), still_bad: p.opus.still_bad }));
  // what kind of real error got past the judge (Opus classes, R differences on missed pages, by class and stratum)
  out.real_errors_passed = Object.fromEntries(['churro', 'typed-print', 'typed-ms'].map((s) => { const x = diffRows.filter((d) => inStratum(d, s) && d.group === 'miss' && L.isR(d.cls_opus)); const y = diffRows.filter((d) => inStratum(d, s) && d.group === 'caught' && L.isR(d.cls_opus)); return [s, { missed_pages: Object.fromEntries(['R1', 'R2', 'R3', 'R4'].map((c) => [c, x.filter((d) => d.cls_opus === c).length])), caught_pages: Object.fromEntries(['R1', 'R2', 'R3', 'R4'].map((c) => [c, y.filter((d) => d.cls_opus === c).length])), misleads_missed: x.filter((d) => d.misleads).length }]; }));

  fs.mkdirSync(RESULTS, { recursive: true });
  // committed rows: CHURRO rows carry no text (the typed rows' word pairs are our own public-domain pages)
  fs.writeFileSync(path.join(RESULTS, 'differences.jsonl'), diffRows.map((d) => JSON.stringify(d)).join('\n') + '\n');
  fs.writeFileSync(path.join(RESULTS, 'pages.jsonl'), pageRows.map((d) => JSON.stringify(d)).join('\n') + '\n');
  fs.writeFileSync(path.join(RESULTS, 'score.json'), JSON.stringify(out, null, 1));
  // the disagreements, listed (scratch, with text, for reading)
  fs.writeFileSync(path.join(OUT, 'disagreements.jsonl'), both.filter((d) => grp(d.cls_opus) !== grp(d.cls_flash)).map((d) => JSON.stringify(d)).join('\n') + '\n');
  console.log(JSON.stringify({ answered: out.answered, controls: Object.fromEntries(WHO.map((w) => [w, out.controls[w].share])), catch: out.catch_rescored.opus, agreement: { exact: out.agreement.exact, grouped: out.agreement.grouped } }, null, 1));
}
