// PRIOR ART: see lib.mjs. The statistics are #670's (`kn`, `clusterCI`, `pairedClusterDiff`) through lib.mjs; the
// classes are #623's `classOf`. This file only tallies the recorded steps of run.mjs into results/score.json and
// results/rows.jsonl (ids, classes, counts and verdict fields; no page words, CHURRO-DS being research use only).
/** #765 scoring. Called by `run.mjs score`; preregistration in scripts/eval/experiments/2026-11-22-judge-blind-read-765.md. */
import fs from 'node:fs';
import path from 'node:path';
import * as L from './lib.mjs';
import { classOf, isR } from '../judge-misses-by-kind-623/lib.mjs';

const STRATA = ['churro-print', 'typed-print', 'churro-ms', 'typed-ms'];
const edBand = (e) => (e == null ? null : e <= 1 ? '1' : e === 2 ? '2' : '3+');

export function score({ OUT, RESULTS, verdictOf, J, jsonl, W }) {
  const all = J(path.join(OUT, 'items.json'));
  const IN = path.join(path.dirname(OUT), 'inputs');
  const flashC = new Map(); for (const r of jsonl(path.join(OUT, 'confirm-flash.jsonl'))) if (r.answers) flashC.set(r.id, r);
  const V = new Map();
  for (const it of all) { const v = verdictOf(it, it.set); if (v) V.set(`${it.set}:${it.id}`, v); }
  const vOf = (it) => V.get(`${it.set}:${it.id}`) ?? null;
  const out = { at: new Date().toISOString(), note: 'B = blind read, then compare; A = the shown judge (committed rows). Catch = the changed word flagged (B) or #670 scorePlant (A).' };

  // ── rows (count-only) ──
  const rows = [];
  for (const it of all) {
    const v = vOf(it);
    const fc = it.kind === 'clean' && it.set === 's1' && v?.flags ? confirmOf(v, flashC.get(it.id)) : null;
    rows.push({ id: it.id, set: it.set, key: it.key, stratum: it.stratum, kind: it.kind, writer: it.writer ?? null, cls: it.cls ?? null, ed: it.ed ?? null,
      A_accepted: it.A?.accepted ?? null, A_caught: it.A?.caught ?? null, good: it.good ?? null, still_bad: it.still_bad ?? null, still_bad_flash: it.still_bad_flash ?? null,
      B_done: !!v, n_diffs: v?.n_diffs ?? null, asked: v?.asked ?? null, step2: v?.step2 ?? null, B_caught: v?.caught ?? null, B_flags: v?.flags ?? null, B_rate: v?.rate ?? null, B_reject: v ? v.reject : null,
      flash_confirmed: fc?.confirmed ?? null, flash_unconfirmed: fc?.unconfirmed ?? null, flash_unasked: fc?.unasked ?? null });
  }
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'rows.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const R = (f) => rows.filter(f);

  // ── stage 1 ──
  const s1 = R((r) => r.set === 's1');
  const cleanA = new Map(s1.filter((r) => r.kind === 'clean').map((r) => [r.key, r.A_accepted === true]));
  const mis = s1.filter((r) => r.kind === 'misread');
  const done = (xs) => xs.filter((r) => r.B_done);
  const catchTab = (xs) => {
    const d = done(xs).map((r) => ({ ...r, page: r.key }));
    const p = L.pairedB(d.map((r) => ({ page: r.page, x: +r.B_caught - +r.A_caught })));
    return { n: xs.length, scored: d.length, pages: new Set(d.map((r) => r.page)).size,
      A: L.rate(d, (r) => r.A_caught), B: L.rate(d, (r) => r.B_caught), B_step2: L.rate(d, (r) => r.step2), B_page_reject: L.rate(d, (r) => r.B_reject),
      B_minus_A: p, both: d.filter((r) => r.A_caught && r.B_caught).length, A_only: d.filter((r) => r.A_caught && !r.B_caught).length, B_only: d.filter((r) => !r.A_caught && r.B_caught).length, neither: d.filter((r) => !r.A_caught && !r.B_caught).length,
      step2_not_flagged: d.filter((r) => r.step2 && !r.B_caught).length, no_step2: d.filter((r) => !r.step2).length };
  };
  const prim = mis.filter((r) => cleanA.get(r.key));
  const P = catchTab(prim);
  out.primary = { ...P, reading: L.readingB(P.B_minus_A), frame: 'misread items on pages whose untouched reference arm A accepted' };
  out.primary.by_stratum = Object.fromEntries([['print', (r) => /print/.test(r.stratum)], ...STRATA.map((s) => [s, (r) => r.stratum === s])].map(([k, f]) => [k, catchTab(prim.filter(f))]));
  out.primary.by_writer = Object.fromEntries(['opus', 'gemini', 'paddle'].map((w) => [w, catchTab(prim.filter((r) => r.writer === w))]));
  out.all128 = catchTab(mis);
  out.all128.by_stratum = Object.fromEntries([['print', (r) => /print/.test(r.stratum)], ...STRATA.map((s) => [s, (r) => r.stratum === s])].map(([k, f]) => [k, catchTab(mis.filter(f))]));
  out.all128.by_writer = Object.fromEntries(['opus', 'gemini', 'paddle'].map((w) => [w, catchTab(mis.filter((r) => r.writer === w))]));
  out.all128.by_writer_material = Object.fromEntries(['opus', 'gemini'].flatMap((w) => ['print', 'ms'].map((m) => [`${w}-${m}`, catchTab(mis.filter((r) => r.writer === w && (m === 'print' ? /print/.test(r.stratum) : r.stratum === 'churro-ms')))])));
  out.all128.by_ed = Object.fromEntries(['1', '2', '3+'].map((b) => [b, catchTab(mis.filter((r) => edBand(r.ed) === b))]));
  out.all128.by_cls = Object.fromEntries([...new Set(mis.map((r) => r.cls))].sort().map((c) => [c, catchTab(mis.filter((r) => r.cls === c))]));

  // ── cost on clean text ──
  const cl = done(s1.filter((r) => r.kind === 'clean'));
  const sum = (xs, f) => xs.reduce((s, r) => s + (f(r) || 0), 0);
  out.clean = {
    pages: cl.length, A_accepted: cl.filter((r) => r.A_accepted).length,
    B_flags: sum(cl, (r) => r.B_flags), B_flags_per_page: +(sum(cl, (r) => r.B_flags) / Math.max(1, cl.length)).toFixed(2),
    B_pages_with_flag: cl.filter((r) => r.B_flags).length, B_rejects: cl.filter((r) => r.B_reject).length, B_accepted: cl.filter((r) => !r.B_reject).length,
    flash_confirmed: sum(cl, (r) => r.flash_confirmed), flash_unconfirmed: sum(cl, (r) => r.flash_unconfirmed), flash_unasked: sum(cl, (r) => r.flash_unasked),
    by_stratum: Object.fromEntries(STRATA.map((s) => { const x = cl.filter((r) => r.stratum === s); return [s, { pages: x.length, A_accepted: x.filter((r) => r.A_accepted).length, B_accepted: x.filter((r) => !r.B_reject).length, flags: sum(x, (r) => r.B_flags), confirmed: sum(x, (r) => r.flash_confirmed), unconfirmed: sum(x, (r) => r.flash_unconfirmed) }]; })),
    both_accept: cl.filter((r) => r.A_accepted && !r.B_reject).length, A_only_accept: cl.filter((r) => r.A_accepted && r.B_reject).length, B_only_accept: cl.filter((r) => !r.A_accepted && !r.B_reject).length,
    B_rejects_among_A_accepted: cl.filter((r) => r.A_accepted && r.B_reject).length,
  };

  // ── controls ──
  const wp = done(s1.filter((r) => r.kind === 'wrong_page'));
  out.controls = { wrong_page: { ...L.kn(wp.filter((r) => r.B_reject).length, wp.length), of: s1.filter((r) => r.kind === 'wrong_page').length } };
  for (const k of ['far', 'near']) {
    const x = done(s1.filter((r) => r.kind === k));
    const pr = x.filter((r) => cleanA.get(r.key));
    out.controls[k] = { B: L.kn(x.filter((r) => r.B_caught).length, x.length), A: L.kn(x.filter((r) => r.A_caught).length, x.length), B_step2: L.kn(x.filter((r) => r.step2).length, x.length),
      by_stratum: Object.fromEntries(['churro-print', 'typed-print'].map((s) => [s, L.kn(x.filter((r) => r.stratum === s && r.B_caught).length, x.filter((r) => r.stratum === s).length)])),
      primary_pages: L.kn(pr.filter((r) => r.B_caught).length, pr.length) };
  }
  const rep = R((r) => r.set === 'rep' && r.B_done);
  const s1by = new Map(s1.map((r) => [r.id, r]));
  const flipC = rep.filter((r) => r.B_caught != null && s1by.get(r.id)?.B_done && s1by.get(r.id).B_caught !== r.B_caught);
  const flipV = rep.filter((r) => s1by.get(r.id)?.B_done && s1by.get(r.id).B_reject !== r.B_reject);
  out.controls.repeats = { items: rep.length, pages: new Set(rep.map((r) => r.key)).size, single_word_items: rep.filter((r) => r.B_caught != null).length,
    catch_flips: flipC.length, verdict_flips: flipV.length, catch_flip_ids: flipC.map((r) => r.id), verdict_flip_ids: flipV.map((r) => r.id) };

  // ── the selection confound, from #623's committed answers (no call) ──
  out.confound = confound(IN, jsonl);

  // ── calls ──
  const calls = jsonl(path.join(OUT, 'opus-calls.jsonl'));
  const pagesOf = (set) => new Set(all.filter((x) => x.set === set).map((x) => x.pid)).size;
  out.calls = { opus_total: calls.length, opus_by_step_set: tally(calls.map((c) => `${c.step}:${c.set}`)), opus_failed: calls.filter((c) => c.cls).length,
    flash_total: jsonl(path.join(OUT, 'confirm-flash.jsonl')).length,
    per_page: Object.fromEntries(['s1', 's2c', 's2t'].map((s) => { const n = calls.filter((c) => c.set === s).length; return [s, { pages: pagesOf(s), opus_calls: n, per_page: +(n / Math.max(1, pagesOf(s))).toFixed(2), candidates: all.filter((x) => x.set === s).length }]; })),
    A_per_candidate: 1, output_tokens: sum(calls, (c) => c.usage?.output_tokens), input_tokens: sum(calls, (c) => (c.usage?.input_tokens || 0) + (c.usage?.cache_read_input_tokens || 0) + (c.usage?.cache_creation_input_tokens || 0)) };

  // ── stage 2 ──
  const s2 = R((r) => (r.set === 's2c' || r.set === 's2t') && r.B_done);
  const s2all = R((r) => r.set === 's2c' || r.set === 's2t');
  const tab2 = (xs) => {
    const sb = xs.filter((r) => r.still_bad), sbf = xs.filter((r) => r.still_bad_flash), g = xs.filter((r) => r.good), ex = xs.filter((r) => !r.good && !r.still_bad);
    return { reads: xs.length,
      still_bad: { n: sb.length, A_rejects: sb.filter((r) => !r.A_accepted).length, B_rejects: sb.filter((r) => r.B_reject).length, both: sb.filter((r) => !r.A_accepted && r.B_reject).length, A_only: sb.filter((r) => !r.A_accepted && !r.B_reject).length, B_only: sb.filter((r) => r.A_accepted && r.B_reject).length },
      still_bad_flash: { n: sbf.length, A_rejects: sbf.filter((r) => !r.A_accepted).length, B_rejects: sbf.filter((r) => r.B_reject).length },
      good: { n: g.length, A_accepts: g.filter((r) => r.A_accepted).length, B_accepts: g.filter((r) => !r.B_reject).length },
      cleaned_away: { n: ex.length, A_rejects: ex.filter((r) => !r.A_accepted).length, B_rejects: ex.filter((r) => r.B_reject).length } };
  };
  out.stage2 = { scored: s2.length, of: s2all.length, all: tab2(s2),
    by_set: { churro: tab2(s2.filter((r) => r.set === 's2c')), typed: tab2(s2.filter((r) => r.set === 's2t')) },
    by_cell: Object.fromEntries([['opus-churro-ms', 'opus', 'churro-ms'], ['gemini-churro-ms', 'gemini', 'churro-ms'], ['opus-churro-print', 'opus', 'churro-print'], ['gemini-churro-print', 'gemini', 'churro-print'], ['gemini-typed-print', 'gemini', 'typed-print'], ['paddle-typed-ms', 'paddle', 'typed-ms']]
      .map(([k, w, s]) => [k, tab2(s2.filter((r) => r.writer === w && r.stratum === s))])) };
  if (!s2.length) out.stage2.note = 'not run';
  else if (s2.length < s2all.length) out.stage2.note = `cut short: ${s2.length} of ${s2all.length} reads scored`;

  W(path.join(RESULTS, 'score.json'), out);
  const f = (t) => `${t.k}/${t.n}`;
  console.log(`primary (${P.scored}/${P.n} scored): A ${f(P.A)} B ${f(P.B)} step2 ${f(P.B_step2)}; B-A ${P.B_minus_A.d} ${JSON.stringify(P.B_minus_A.ci95)} -> ${out.primary.reading}`);
  for (const [k, t] of Object.entries(out.primary.by_stratum)) console.log(`  ${k}: A ${f(t.A)} B ${f(t.B)}`);
  for (const [k, t] of Object.entries(out.all128.by_writer_material)) console.log(`  all ${k}: A ${f(t.A)} B ${f(t.B)}`);
  console.log(`all 128: A ${f(out.all128.A)} B ${f(out.all128.B)}; clean: ${JSON.stringify({ pages: out.clean.pages, flags: out.clean.B_flags, rejects: out.clean.B_rejects, conf: out.clean.flash_confirmed, unconf: out.clean.flash_unconfirmed })}`);
  console.log(`controls: wrong page ${f(out.controls.wrong_page)}, far ${f(out.controls.far.B)}, near ${f(out.controls.near.B)}, repeats flips catch ${flipC.length} verdict ${flipV.length} of ${rep.length}`);
  console.log(`confound: ${JSON.stringify(out.confound)}`);
  if (s2.length) console.log(`stage 2: ${JSON.stringify(out.stage2.all)}`);
}

/** Flash's answers on the places B flagged on a clean reference: class R means a confirmed fault in the reference. */
function confirmOf(v, fr) {
  const flagged = v.c.diffs.filter((d) => d.flag);
  if (!fr) return { confirmed: 0, unconfirmed: 0, unasked: flagged.length };
  // in confirm(), places were renumbered 1..k in the flagged order with the same X/Y labels; recompute their flags
  let confirmed = 0, unconfirmed = 0;
  const byN = new Map(fr.answers.map((a) => [a.n, a]));
  flagged.forEach((d, j) => { const a = byN.get(j + 1); if (a && isR(classOf(d, a, d.read_is))) confirmed++; else unconfirmed++; });
  return { confirmed, unconfirmed, unasked: 0 };
}

function confound(IN, jsonl) {
  const dir = path.join(IN, 'm623/items');
  if (!fs.existsSync(dir)) return null;
  const last = (f) => { const m = new Map(); for (const r of jsonl(f)) if (r.answers) m.set(r.key, r); return m; };
  const O = last(path.join(IN, 'm623/answers-opus.jsonl')), F = last(path.join(IN, 'm623/answers-flash.jsonl'));
  let places = 0, same = 0, oR = 0, oRfR = 0, fR = 0, fRoR = 0, bothNonR = 0, oNonR = 0;
  for (const f of fs.readdirSync(dir)) {
    const it = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const o = O.get(it.key), fl = F.get(it.key); if (!o || !fl) continue;
    const on = new Map(o.answers.map((a) => [a.n, a])), fn = new Map(fl.answers.map((a) => [a.n, a]));
    for (const d of it.asked_items) {
      if (d.side === 'control') continue;
      const a = on.get(d.n), b = fn.get(d.n); if (!a || !b) continue;
      places++; if (a.prints === b.prints) same++;
      const ro = isR(classOf(d, a, d.read_is)), rf = isR(classOf(d, b, d.read_is));
      if (ro) { oR++; if (rf) oRfR++; } else { oNonR++; if (!rf) bothNonR++; }
      if (rf) { fR++; if (ro) fRoR++; }
    }
  }
  return { places, prints_agree: L.kn(same, places), opus_R: oR, flash_R_given_opus_R: L.kn(oRfR, oR), opus_R_given_flash_R: L.kn(fRoR, fR), flash_notR_given_opus_notR: L.kn(bothNonR, oNonR) };
}
const tally = (xs) => { const t = {}; for (const x of xs) t[x] = (t[x] ?? 0) + 1; return t; };
