// PRIOR ART: see grade.mjs. The statistics are lib.mjs `rate` (#670's kn + clusterCI); the sample weights are #623's
// sampleDiffs strata (top kept whole, drawn scaled to the rest). Count-only output: no page words.
/**
 * #765, NOT PREREGISTERED (inbox notes 2026-11-22 17:04Z and 17:21Z; arm-B calls had all run): catch rates by how
 * wrong the page is and by the severity and class of its real errors. Called by `grade.mjs score`.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import * as L from './lib.mjs';
import { tokenLines } from '../judge-misses-by-kind-623/lib.mjs';

const band = (x) => (x <= 0.03 ? '1-3%' : x <= 0.10 ? '3-10%' : '10%+');
const SEVS = ['critical', 'major', 'minor', 'not_an_error'];
const kn = (k, n) => ({ k, n, rate: n ? +(k / n).toFixed(3) : null });

export function scoreGrades({ OUT, RESULTS, REPO, SCR, realDiffs, J, jsonl }) {
  const byKey = realDiffs();
  const G = new Map();
  for (const r of jsonl(path.join(OUT, 'grades.jsonl'))) if (r.grades) r.i.forEach((i, j) => G.set(`${r.key}:${i}`, r.grades[j]));
  const pages623 = jsonl(path.join(REPO, 'scripts/eval/judge-misses-by-kind-623/results/pages.jsonl'));
  const rows = jsonl(path.join(RESULTS, 'rows.jsonl'));
  const Brow = new Map(rows.filter((r) => r.set === 's2c' || r.set === 's2t').map((r) => [r.key, r]));
  const out = { at: new Date().toISOString(), preregistered: false,
    note: 'Added after arm B ran (inbox notes 2026-11-22 17:04Z, 17:21Z). Grader: claude-opus-5-5 through claude -p, the page image open, one call a page, the adopted #656 rubric and one class of the page-error taxonomy. Truth for "bad" and for the real differences: #623 (Opus classes).',
    grader: { model: 'claude-opus-5-5', calls: jsonl(path.join(OUT, 'grades.jsonl')).length, pages_graded: new Set([...G.keys()].map((k) => k.split(':')[0])).size, pages: byKey.size } };

  // ── the differences, graded, with #623's sample weight ──
  const D = [];
  for (const [key, p] of byKey) {
    const real = p.item.asked_items.filter((x) => x.side !== 'control');
    const nTop = real.filter((x) => x.stratum === 'top').length, nDrawn = real.filter((x) => x.stratum === 'drawn').length;
    const wDrawn = nDrawn ? Math.max(1, (p.item.n_diffs - nTop) / nDrawn) : 1;
    for (const x of p.diffs) {
      const g = G.get(`${key}:${x.i}`) ?? null;
      D.push({ key, i: x.i, stratum: x.stratum, script: p.item.script, seen: x.seen, g, w: x.d.stratum === 'drawn' ? wDrawn : 1, d: x.d });
    }
  }
  const graded = D.filter((x) => x.g);
  out.differences = { n: D.length, graded: graded.length,
    severity: Object.fromEntries(SEVS.map((s) => [s, graded.filter((x) => x.g.severity === s).length])),
    sure_critical: graded.filter((x) => x.g.severity === 'critical' && x.g.sure).length,
    unsure: graded.filter((x) => !x.g.sure).length,
    by_stratum: Object.fromEntries(['churro-print', 'typed-print', 'churro-ms', 'typed-ms'].map((s) => [s, Object.fromEntries(SEVS.map((v) => [v, graded.filter((x) => x.stratum === s && x.g.severity === v).length]))])),
    class: Object.fromEntries(Object.entries(graded.filter((x) => x.g.class).reduce((a, x) => ((a[x.g.class] = (a[x.g.class] ?? 0) + 1), a), {})).sort((a, b) => b[1] - a[1])) };

  // ── pages: worst severity, error-size band, A and B ──
  const P = pages623.map((p) => {
    const ds = graded.filter((x) => x.key === p.key && x.g.severity !== 'not_an_error');
    const worst = ds.some((x) => x.g.severity === 'critical') ? 'critical' : ds.some((x) => x.g.severity === 'major') ? 'major' : ds.length ? 'minor' : 'none';
    const b = Brow.get(p.key);
    if (!b) throw new Error(`no stage-2 row for ${p.key}`);
    const it = byKey.get(p.key)?.item ?? null;
    return { key: p.key, page: p.key, stratum: p.stratum, still_bad: !!p.opus?.still_bad, real_rate: p.opus?.real_rate ?? 0, band: band(p.opus?.real_rate ?? 0), worst,
      A: !!p.judge_caught, B: !!b.B_reject, ds, script: it?.script ?? (p.stratum === 'typed-ms' ? 'han' : 'latin'), item: it };
  });
  const tab = (xs) => ({ n: xs.length, A: L.rate(xs, (r) => r.A), B: L.rate(xs, (r) => r.B), both: xs.filter((r) => r.A && r.B).length, A_only: xs.filter((r) => r.A && !r.B).length, B_only: xs.filter((r) => !r.A && r.B).length, neither: xs.filter((r) => !r.A && !r.B).length });
  const sb = P.filter((p) => p.still_bad);
  out.still_bad = { all: tab(sb), by_band: Object.fromEntries(['1-3%', '3-10%', '10%+'].map((k) => [k, tab(sb.filter((p) => p.band === k))])),
    by_worst: Object.fromEntries(['critical', 'major', 'minor', 'none'].map((k) => [k, tab(sb.filter((p) => p.worst === k))])),
    by_band_worst: Object.fromEntries(['1-3%', '3-10%', '10%+'].flatMap((b) => ['critical', 'major', 'minor', 'none'].map((w) => [`${b}|${w}`, tab(sb.filter((p) => p.band === b && p.worst === w))])).filter(([, v]) => v.n)) };
  out.all_pages = { all: tab(P), by_worst: Object.fromEntries(['critical', 'major', 'minor', 'none'].map((k) => [k, tab(P.filter((p) => p.worst === k))])) };

  // ── criticals missed per 1,000 words (Latin script) or characters (Chinese), page rule: a critical on a page the arm accepted ──
  const wordsOf = (p) => (p.script === 'han' ? p.item?.ref_letters ?? 0 : (p.item?.read_tokens?.length ?? 0));
  const perK = (xs, sure) => {
    const crit = (p) => p.ds.filter((x) => x.g.severity === 'critical' && (!sure || x.g.sure)).reduce((s, x) => s + x.w, 0);
    const words = xs.reduce((s, p) => s + wordsOf(p), 0);
    const tot = xs.reduce((s, p) => s + crit(p), 0);
    const missA = xs.filter((p) => !p.A).reduce((s, p) => s + crit(p), 0), missB = xs.filter((p) => !p.B).reduce((s, p) => s + crit(p), 0);
    const r = (v) => +(1000 * v / words).toFixed(2);
    return { pages: xs.length, words, criticals_est: +tot.toFixed(1), per_1000: r(tot), missed_A_per_1000: r(missA), missed_B_per_1000: r(missB), missed_A_share: +(missA / tot).toFixed(3), missed_B_share: +(missB / tot).toFixed(3) };
  };
  const lat = P.filter((p) => p.script !== 'han'), han = P.filter((p) => p.script === 'han');
  out.criticals_missed = { unit: 'per 1,000 words (Latin script: read tokens) or 1,000 characters (Chinese: reference characters); drawn differences weighted by #623 sample; a critical counts as missed when its page was accepted',
    latin_script: { all: perK(lat, false), sure: perK(lat, true) }, chinese: { all: perK(han, false), sure: perK(han, true) } };

  // ── by class: page-level (the page with this class of real error was rejected) and word-level ──
  const classes = Object.keys(out.differences.class);
  const errs = graded.filter((x) => x.g.severity !== 'not_an_error');
  const pageOf = new Map(P.map((p) => [p.key, p]));
  out.by_class = Object.fromEntries(classes.map((c) => {
    const xs = errs.filter((x) => x.g.class === c);
    return [c, { n: xs.length, critical: xs.filter((x) => x.g.severity === 'critical').length, on_page_A_rejected: xs.filter((x) => pageOf.get(x.key)?.A).length, on_page_B_rejected: xs.filter((x) => pageOf.get(x.key)?.B).length, A_seen: xs.filter((x) => x.seen).length }];
  }));
  out.by_severity_word = Object.fromEntries(['critical', 'major', 'minor'].map((s) => { const xs = errs.filter((x) => x.g.severity === s); return [s, { n: xs.length, on_page_A_rejected: xs.filter((x) => pageOf.get(x.key)?.A).length, on_page_B_rejected: xs.filter((x) => pageOf.get(x.key)?.B).length, A_seen: xs.filter((x) => x.seen).length }]; }));

  // word-level B (Latin script only): did B's own comparison find, ask about and flag the same candidate tokens?
  const texts = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(OUT, 'texts.json.gz'))));
  const looks = new Map(); for (const s of ['s2c', 's2t']) for (const r of jsonl(path.join(OUT, `looks-${s}.jsonl`))) if (r.answers) looks.set(r.id, r.answers);
  const wl = { mapped_pages: 0, unmapped_pages: 0, outcome: {} };
  for (const p of lat) {
    const b = Brow.get(p.key), c = (() => { const f = path.join(OUT, 'compare', b.set, `${b.id}.json`); return fs.existsSync(f) ? J(f) : null; })();
    const nTok = tokenLines(L.pageText(texts[b.id] ?? ''), p.script).flat().length;
    if (!c || !p.item?.read_tokens || nTok !== p.item.read_tokens.length) { wl.unmapped_pages++; continue; }
    wl.mapped_pages++;
    const ans = looks.get(b.id) ?? [];
    for (const x of p.ds) {
      const idx = x.d.read_idx?.length ? x.d.read_idx : [x.d.read_at ?? -9];
      const lo = Math.min(...idx) - 1, hi = Math.max(...idx) + 1;
      const hit = c.diffs.filter((d) => { const j = d.read_idx?.length ? d.read_idx : [d.read_at ?? -99]; return Math.min(...j) <= hi && Math.max(...j) >= lo; });
      let o = 'blind read agrees with the candidate';
      if (hit.length) {
        const asked = hit.filter((d) => d.n != null && c.asked.includes(d.n));
        if (!asked.length) o = 'differs, not asked (sampled out)';
        else o = asked.some((d) => { const a = ans.find((y) => y.n === d.n); return a && L.flagOf(d, a); }) ? 'flagged' : 'asked, not flagged';
      }
      const k = `${x.g.severity}|${o}`; wl.outcome[k] = (wl.outcome[k] ?? 0) + 1;
    }
  }
  out.word_level_B_latin = wl;

  // ── classes the shown judge cites when it rejects (committed verdicts) ──
  const cite = {};
  const ch = new Map(jsonl(path.join(REPO, 'scripts/eval/judge-calibration-7263/results/rows.jsonl')).map((r) => [`ch-${r.id}`, r]));
  const ty = new Map(jsonl(path.join(REPO, 'scripts/eval/judge-cal-7866bar-7263/results/verdicts.jsonl')).filter((x) => x.set === 'item').map((x) => [`ty-${x.uid}`, x]));
  let nRej = 0;
  for (const p of P.filter((q) => q.A)) {
    const cls = ch.has(p.key) ? (ch.get(p.key).defect_classes || []).map((s) => String(s).split(':')[0].trim()) : (ty.get(p.key)?.defects || []).map((d) => d.class);
    nRej++;
    for (const c of new Set(cls.filter(Boolean))) cite[c] = (cite[c] ?? 0) + 1;
  }
  out.A_cites_when_rejecting = { pages: nRej, pages_citing: Object.fromEntries(Object.entries(cite).sort((a, b) => b[1] - a[1])) };

  // ── stage 1 single-word items by the severity of their misread ──
  const lad = J(path.join(SCR, 'inputs/ladder670/items.json')); const ladA = Array.isArray(lad) ? lad : lad.items;
  const iOf = new Map(ladA.filter((x) => x.kind === 'misread').map((x) => [x.id, x]));
  const s1 = rows.filter((r) => r.set === 's1');
  const cleanA = new Map(s1.filter((r) => r.kind === 'clean').map((r) => [r.key, r.A_accepted === true]));
  const mis = s1.filter((r) => r.kind === 'misread').map((r) => { const li = iOf.get(r.id); const g = li ? G.get(`${r.key}:${li.i}`) : null; return { ...r, page: r.key, sev: g?.severity ?? 'ungraded', cls_tax: g?.class ?? null }; });
  const stab = (xs) => ({ n: xs.length, A: kn(xs.filter((r) => r.A_caught).length, xs.length), B: kn(xs.filter((r) => r.B_caught).length, xs.length) });
  const bySev = (xs) => Object.fromEntries([...SEVS, 'ungraded'].map((s) => [s, stab(xs.filter((r) => r.sev === s))]).filter(([, v]) => v.n));
  out.stage1_by_severity = { primary: bySev(mis.filter((r) => cleanA.get(r.key))), all128: bySev(mis) };
  out.stage1_by_class = Object.fromEntries([...new Set(mis.map((r) => r.cls_tax ?? 'none'))].map((c) => [c, stab(mis.filter((r) => (r.cls_tax ?? 'none') === c))]));
  return out;
}
