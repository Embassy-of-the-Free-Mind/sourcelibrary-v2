#!/usr/bin/env node
// PRIOR ART: scripts/eval/lite-vs-hydrogen-1923/score.mjs (the same headline, invented-text count, by-language rows and
//   sign test for exactly two arms plus a Spanish part; arm names and Part B are fixed in it) and
//   route-judge-6740/paired-arm.mjs score (run beside this; compares each arm with one baseline only).
//
// v3#1948. Reads JOB_SCRATCH/{judge,arms} and writes the committed results: scores.json, key.json,
// verdicts-opus.jsonl, one arms/<arm>.jsonl (meta + text) and arms/<arm>-calls.jsonl (usage records) per new arm.
//   node scripts/eval/qwen4-gemma4-tr-1948/score.mjs --res=scripts/eval/route-judge-6740/results/qwen4-gemma4-translation-1948
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { wilson } from '../lib/agreement-stats.mjs';
import { binomTwoSided } from '../lib/paired-stats.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const RES = arg('res'), SCR = process.env.JOB_SCRATCH, JD = path.join(SCR, 'judge');
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const jl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const OLD = ['hydrogen-low', 'flash-lite'], NEW = ['qwen4-35b', 'gemma-4-31b', 'gemma-4-26b', 'qwen4-max'], ARMS = [...OLD, ...NEW];
const DEC7 = { 'hydrogen-low': 55, 'flash-lite': 41 };

const key = J(path.join(JD, 'key.json'));
const V = new Map(); for (const r of jl(path.join(JD, 'verdicts-opus.jsonl'))) if (r.verdict && !V.has(r.id)) V.set(r.id, r.verdict);
const items = key.filter((k) => k.kind === 'item');
const W = (k, n) => (n ? wilson(k, n).map((x) => Math.round(100 * x)) : null);
const INVENT = new Set(['T7', 'T10', 'O1']);
const invented = (v) => (v.defects || []).filter((d) => INVENT.has(d.class) && d.severity !== 'cosmetic');
const mean = (xs) => (xs.length ? +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2) : null);
// strict (headline): a reply the one-tag split refused twice is a failed page, whatever the judge said of its prose.
const ok = (k, strict) => { const v = V.get(k.id); return !!v && v.accept && !(strict && k.lenient); };
const of = (a) => items.filter((k) => k.route === a);

const out = { generated_by: 'scripts/eval/qwen4-gemma4-tr-1948/score.mjs (#1948)', verdicts: V.size, judge_items: key.length, unjudged: key.filter((k) => !V.has(k.id)).length, arms: {}, anchors: {}, paired: {}, by_language: {}, controls: {}, repeats: {} };
for (const a of ARMS) {
  const all = of(a), its = all.filter((k) => V.has(k.id)), n = 70;
  const k = all.filter((x) => ok(x, true)).length;
  out.arms[a] = {
    accepted: { k, n, wilson95_pct: W(k, n) }, accepted_as_judged: its.filter((x) => ok(x, false)).length, judged: its.length,
    failed_pages: its.filter((x) => x.lenient).map((x) => ({ page_id: x.page_id, lang: x.lang, judged_accept: V.get(x.id).accept })),
    mean_fidelity: mean(its.map((x) => Number(V.get(x.id).fidelity))),
    invented_pages: its.filter((x) => invented(V.get(x.id)).length).length,
    invented_pages_outside_notes_T7_O1: its.filter((x) => invented(V.get(x.id)).some((d) => d.class !== 'T10')).length,
    invented_by_class: Object.fromEntries([...INVENT].map((c) => [c, its.reduce((s, x) => s + invented(V.get(x.id)).filter((d) => d.class === c).length, 0)])),
    wrong_text_pages: its.filter((x) => (V.get(x.id).defects || []).some((d) => d.severity === 'wrong_text')).length,
    defects_misleads_or_wrong_by_class: its.flatMap((x) => (V.get(x.id).defects || []).filter((d) => d.severity !== 'cosmetic')).reduce((m, d) => ((m[d.class] = (m[d.class] || 0) + 1), m), {}),
  };
  const c = key.filter((x) => x.kind === 'wrong_page' && x.route === a && V.has(x.id));
  out.controls[a] = { caught: c.filter((x) => !V.get(x.id).accept && Number(V.get(x.id).fidelity) <= 2).length, rejected: c.filter((x) => !V.get(x.id).accept).length, n: c.length };
  const r = key.filter((x) => x.kind === 'repeat' && x.route === a && V.has(x.id) && V.has(x.repeat_of));
  out.repeats[a] = { agree: r.filter((x) => V.get(x.id).accept === V.get(x.repeat_of).accept).length, n: r.length };
}
for (const a of OLD) out.anchors[a] = { dec7: DEC7[a], today: out.arms[a].accepted.k, moved: out.arms[a].accepted.k - DEC7[a], drift_flag: Math.abs(out.arms[a].accepted.k - DEC7[a]) > 6 };
const pairs = [['flash-lite', 'hydrogen-low'], ...NEW.flatMap((a) => OLD.map((b) => [a, b]))];
for (const [a, b] of pairs) {
  let both = 0, newOnly = 0, oldOnly = 0, neither = 0;
  for (const x of of(a)) {
    const y = of(b).find((z) => z.page_id === x.page_id);
    if (!y || !V.has(x.id) || !V.has(y.id)) continue;
    const p = ok(x, true), q = ok(y, true);
    if (p && q) both++; else if (p) newOnly++; else if (q) oldOnly++; else neither++;
  }
  out.paired[`${a} vs ${b}`] = { both, new_only: newOnly, old_only: oldOnly, neither, sign_test_p: newOnly + oldOnly ? +binomTwoSided(newOnly, newOnly + oldOnly).toPrecision(2) : 1 };
}
for (const lang of [...new Set(items.map((x) => x.lang))]) out.by_language[lang] = Object.fromEntries(ARMS.map((a) => { const l = of(a).filter((x) => x.lang === lang); return [a, `${l.filter((x) => ok(x, true)).length}/${l.length}`]; }));

fs.mkdirSync(path.join(RES, 'arms'), { recursive: true });
out.new_arm_tokens = {};
for (const a of NEW) {
  const dir = path.join(SCR, 'arms', a, 'tr');
  const calls = jl(path.join(dir, 'calls.jsonl'));
  const metas = fs.readdirSync(dir).filter((f) => f.endsWith('.meta.json')).sort().map((f) => J(path.join(dir, f)));
  fs.writeFileSync(path.join(RES, 'arms', `${a}.jsonl`), metas.map((m) => JSON.stringify({ ...m, text: m.exit === 0 ? fs.readFileSync(path.join(dir, `${m.page_id}.txt`), 'utf8') : null })).join('\n') + '\n');
  fs.copyFileSync(path.join(dir, 'calls.jsonl'), path.join(RES, 'arms', `${a}-calls.jsonl`));
  const sum = (f) => calls.reduce((s, r) => s + (r[f] || 0), 0);
  out.new_arm_tokens[a] = {
    endpoint: metas[0].endpoint, providers_served: [...new Set(calls.map((r) => r.provider).filter(Boolean))], sampling: metas[0].sampling, sampling_from: metas[0].sampling_from,
    calls: calls.length, pages: metas.length, totals: { input: sum('input'), output: sum('output'), reasoning: sum('reasoning'), cached: sum('cached') },
    per_page_incl_retries: { input: Math.round(sum('input') / metas.length), output: Math.round(sum('output') / metas.length) },
    billed_usd: +sum('usd').toFixed(4), usd_per_1000_pages: +((1000 * sum('usd')) / metas.length).toFixed(2),
  };
}
out.openrouter_billed_usd = +jl(path.join(SCR, 'arms', 'ledger.jsonl')).reduce((s, r) => s + r.usd, 0).toFixed(4);
const cl = jl(path.join(SCR, 'claude-calls.jsonl')).filter((r) => String(r.label).startsWith('1923:'));
const s = (f) => cl.reduce((a, r) => a + (r[f] || 0), 0);
out.judge_tokens = { calls: cl.length, input: s('input'), cache_read: s('cache_read'), cache_create: s('cache_create'), output: s('output'), list_usd: +s('cost_usd').toFixed(2) };

for (const f of ['key.json', 'verdicts-opus.jsonl', 'recipe.json', 'paired-score.json']) if (fs.existsSync(path.join(JD, f))) fs.copyFileSync(path.join(JD, f), path.join(RES, f));
fs.writeFileSync(path.join(RES, 'packet.json.gz'), gzipSync(fs.readFileSync(path.join(JD, 'packet.json')), { level: 9 }));
fs.writeFileSync(path.join(RES, 'scores.json'), JSON.stringify(out, null, 1) + '\n');
console.log(JSON.stringify(out, null, 1));
