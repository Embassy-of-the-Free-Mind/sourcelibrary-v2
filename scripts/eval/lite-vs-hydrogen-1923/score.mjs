#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/paired-arm.mjs score (accept k/n, Wilson, controls, noise floor, sign test:
//   run first, and its paired-score.json is the file of record) and scripts/eval/gemini4-1476/score.mjs (the #1476
//   invented-text count: T7/T10/O1 marked misleads or wrong_text). This adds only what #1923's brief asks for beyond
//   paired-arm.mjs: the headline that counts Flash-Lite's 2 parser-refused pages as failures, invented text, by-language
//   rows, the paired sign test on that headline, Part B's defect counts, and Flash-Lite's tokens and list price per
//   1,000 pages.
//
//   node scripts/eval/lite-vs-hydrogen-1923/score.mjs --res=scripts/eval/route-judge-6740/results/<slug> --tokens=FILE
import fs from 'node:fs';
import path from 'node:path';
import { wilson } from '../lib/agreement-stats.mjs';
import { binomTwoSided } from '../lib/paired-stats.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const RES = arg('res'), TOK = arg('tokens');
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const verdicts = (dir) => { const m = new Map(); for (const l of fs.readFileSync(path.join(dir, 'verdicts-opus.jsonl'), 'utf8').split('\n').filter(Boolean)) { const r = JSON.parse(l); if (r.verdict && !m.has(r.id)) m.set(r.id, r.verdict); } return m; };
const W = (k, n) => (n ? wilson(k, n).map((x) => Math.round(100 * x)) : null);
const kn = (k, n) => ({ k, n, text: `${k}/${n}`, wilson95_pct: W(k, n) });
const INVENT = new Set(['T7', 'T10', 'O1']);
const invented = (v) => (v.defects || []).filter((d) => INVENT.has(d.class) && d.severity !== 'cosmetic');
const mean = (xs) => (xs.length ? +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2) : null);
const out = { generated_by: 'scripts/eval/lite-vs-hydrogen-1923/score.mjs (#1923)' };

// ---- Part A
{
  const dir = path.join(RES, 'part-a'), key = J(path.join(dir, 'key.json')), V = verdicts(dir);
  const items = key.filter((k) => k.kind === 'item');
  const arms = ['hydrogen-low', 'flash-lite'];
  const ok = (k, strict) => { const v = V.get(k.id); return !!v && v.accept && !(strict && k.lenient); };
  const A = out.part_a = { arms: {}, by_language: {}, paired: {}, controls: {}, repeats: {} };
  for (const a of arms) {
    const its = items.filter((k) => k.route === a && V.get(k.id));
    const n = items.filter((k) => k.route === a).length; // every page; a refused read is a failure in the headline
    A.arms[a] = {
      accepted_headline: kn(items.filter((k) => k.route === a && ok(k, true)).length, n),
      accepted_as_judged: kn(its.filter((k) => ok(k, false)).length, its.length),
      unjudged: n - its.length,
      lenient_pages: its.filter((k) => k.lenient).map((k) => ({ page_id: k.page_id, lang: k.lang, judged_accept: V.get(k.id).accept, fidelity: V.get(k.id).fidelity })),
      tag_mismatch_pages: its.filter((k) => k.tag_mismatch).length,
      mean_fidelity: mean(its.map((k) => Number(V.get(k.id).fidelity))),
      invent_pages: its.filter((k) => invented(V.get(k.id)).length).length,
      invent_defects: its.reduce((s, k) => s + invented(V.get(k.id)).length, 0),
      invent_by_class: Object.fromEntries([...INVENT].map((c) => [c, its.reduce((s, k) => s + invented(V.get(k.id)).filter((d) => d.class === c).length, 0)])),
      wrong_text_pages: its.filter((k) => (V.get(k.id).defects || []).some((d) => d.severity === 'wrong_text')).length,
    };
  }
  for (const strict of [true, false]) {
    let lo = 0, ho = 0, both = 0, neither = 0, fd = [];
    for (const h of items.filter((k) => k.route === 'hydrogen-low')) {
      const l = items.find((k) => k.route === 'flash-lite' && k.page_id === h.page_id);
      if (!l || !V.get(h.id) || !V.get(l.id)) continue;
      const a = ok(h, strict), b = ok(l, strict);
      if (a && b) both++; else if (b) lo++; else if (a) ho++; else neither++;
      fd.push(Number(V.get(l.id).fidelity) - Number(V.get(h.id).fidelity));
    }
    A.paired[strict ? 'headline' : 'as_judged'] = { both, lite_only: lo, hydrogen_only: ho, neither, sign_test_p: lo + ho ? +binomTwoSided(lo, lo + ho).toFixed(3) : null, fidelity_diff_lite_minus_hydrogen: mean(fd) };
  }
  for (const lang of [...new Set(items.map((k) => k.lang))]) {
    A.by_language[lang] = Object.fromEntries(arms.map((a) => { const its = items.filter((k) => k.route === a && k.lang === lang); return [a, `${its.filter((k) => ok(k, true)).length}/${its.length}`]; }));
  }
  for (const a of arms) {
    const c = key.filter((k) => k.kind === 'wrong_page' && k.route === a && V.get(k.id));
    A.controls[a] = { caught: c.filter((k) => !V.get(k.id).accept && Number(V.get(k.id).fidelity) <= 2).length, rejected: c.filter((k) => !V.get(k.id).accept).length, n: c.length };
    const r = key.filter((k) => k.kind === 'repeat' && k.route === a && V.get(k.id) && V.get(k.repeat_of));
    A.repeats[a] = { agree: r.filter((k) => V.get(k.id).accept === V.get(k.repeat_of).accept).length, n: r.length, fidelity_abs_diff: mean(r.map((k) => Math.abs(V.get(k.id).fidelity - V.get(k.repeat_of).fidelity))) };
  }
}

// ---- Part B
{
  const dir = path.join(RES, 'part-b'), key = J(path.join(dir, 'key.json')), V = verdicts(dir);
  const its = key.filter((k) => k.kind === 'item' && V.get(k.id));
  const n = key.filter((k) => k.kind === 'item').length;
  const DEF = { omission: ['T9', 'O5'], invented: ['T7', 'T10', 'O1'], wrong_sense: ['T8', 'O6', 'O7'], untranslated_english: ['T2'], broken_or_truncated: ['T1', 'D1', 'O4'] };
  const defects = {};
  for (const [name, codes] of Object.entries(DEF)) {
    const per = its.map((k) => (V.get(k.id).defects || []).filter((d) => codes.includes(d.class) && d.severity !== 'cosmetic'));
    defects[name] = { pages: per.filter((d) => d.length).length, defects: per.reduce((s, d) => s + d.length, 0) };
  }
  const by = {}; for (const k of key.filter((x) => x.kind === 'item')) { by[k.lang] ??= { k: 0, n: 0 }; by[k.lang].n++; if (V.get(k.id)?.accept) by[k.lang].k++; }
  const c = key.filter((k) => k.kind === 'wrong_page' && V.get(k.id));
  const r = key.filter((k) => k.kind === 'repeat' && V.get(k.id) && V.get(k.repeat_of));
  out.part_b = {
    accepted: kn(its.filter((k) => V.get(k.id).accept).length, n), unjudged: n - its.length,
    mean_fidelity: mean(its.map((k) => Number(V.get(k.id).fidelity))),
    wrong_text_pages: its.filter((k) => (V.get(k.id).defects || []).some((d) => d.severity === 'wrong_text')).length,
    defects_misleads_or_wrong: defects, defect_classes: DEF,
    by_language: Object.fromEntries(Object.entries(by).map(([l, x]) => [l, `${x.k}/${x.n}`])),
    controls: { caught: c.filter((k) => !V.get(k.id).accept && Number(V.get(k.id).fidelity) <= 2).length, rejected: c.filter((k) => !V.get(k.id).accept).length, n: c.length },
    repeats: { agree: r.filter((k) => V.get(k.id).accept === V.get(k.repeat_of).accept).length, n: r.length },
  };
}

// ---- Flash-Lite tokens and list price (scripts/lib/model-pricing.mjs: $0.25 in / $1.50 out per 1M; Batch API half)
if (TOK) {
  const rows = fs.readFileSync(TOK, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const first = new Map(); for (const r of rows) if (!first.has(r.page_id)) first.set(r.page_id, r);
  const calls = rows.length, pages = first.size;
  const sum = (f) => rows.reduce((s, r) => s + (r[f] || 0), 0);
  const per = { input: +(sum('input') / pages).toFixed(0), output: +(sum('output') / pages).toFixed(0), thinking: +(sum('thinking') / pages).toFixed(0), cached: +(sum('cached') / pages).toFixed(0) };
  const usd = rows.reduce((s, r) => s + r.list_usd, 0);
  out.flash_lite_tokens = { calls, pages, retries: calls - pages, totals: { input: sum('input'), output: sum('output'), thinking: sum('thinking'), cached: sum('cached') }, per_page_incl_retries: per, list_usd_total: +usd.toFixed(4),
    usd_per_1000_pages: { standard: +((1000 * usd) / pages).toFixed(2), batch: +((500 * usd) / pages).toFixed(2) } };
}

// ---- Judge calls (claude-cli.mjs usage log)
const cl = arg('claude-log');
if (cl && fs.existsSync(cl)) {
  const rows = fs.readFileSync(cl, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.model === 'opus');
  const s = (f) => rows.reduce((a, r) => a + (r[f] || 0), 0);
  out.judge_tokens = { calls: rows.length, input: s('input'), cache_read: s('cache_read'), cache_create: s('cache_create'), output: s('output'), list_usd: +s('cost_usd').toFixed(2) };
}

fs.writeFileSync(path.join(RES, 'scores.json'), JSON.stringify(out, null, 1) + '\n');
console.log(JSON.stringify(out, null, 1));
