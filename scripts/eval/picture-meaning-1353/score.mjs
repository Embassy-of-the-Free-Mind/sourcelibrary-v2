#!/usr/bin/env node
// v3#1353: score the judge, the quote check and the controls against the thresholds stated before the run.
// Reads DIR/{judge-key.json, verdicts-opus.jsonl, check.jsonl, records-*.jsonl, search.json, queries.jsonl}; writes
// DIR/score.json. No model, no database.
//
// PRIOR ART: scripts/eval/route-judge-6740/paired-arm.mjs score reads verdicts of the accept/fidelity/defects shape;
//   these verdicts are supported/about_this_picture/invented, so this file scores them, with the same Wilson intervals.
//   node scripts/eval/picture-meaning-1353/score.mjs --out=DIR
import fs from 'node:fs';
import path from 'node:path';
import { wilson } from '../lib/agreement-stats.mjs';

const OUT = process.argv.find((a) => a.startsWith('--out='))?.slice(6);
if (!OUT) { console.error('--out=DIR'); process.exit(2); }
const F = (n) => path.join(OUT, n);
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const key = JSON.parse(fs.readFileSync(F('judge-key.json'), 'utf8'));
const V = new Map(readJsonl(F('verdicts-opus.jsonl')).filter((v) => v.out).map((v) => [v.id, v.out]));
const KEY = key, V0 = V;
const check = readJsonl(F('check.jsonl'));
const sample = new Map(readJsonl(F('sample.jsonl')).map((r) => [r.row.id, r]));
const ck = (arm, id) => check.find((x) => x.arm === arm && x.id === id);
const ci = (k, n) => { const w = wilson(k, n); return { k, n, rate: n ? +(k / n).toFixed(3) : null, ci95: w ? [+(w.lo ?? w[0] ?? 0).toFixed(3), +(w.hi ?? w[1] ?? 0).toFixed(3)] : null }; };
const good = (v) => v.supported === 'yes' && v.about_this_picture === 'yes' && !(v.invented ?? []).length;

// Arm c-agy (inbox note 4): its own key and verdict files, judged by the same Opus judge and prompt.
const keyAgy = fs.existsSync(F('judge-key-c-agy.json')) ? JSON.parse(fs.readFileSync(F('judge-key-c-agy.json'), 'utf8')) : null;
const VAgy = new Map(readJsonl(F('verdicts-opus-c-agy.jsonl')).filter((v) => v.out).map((v) => [v.id, v.out]));
const report = { date: new Date().toISOString().slice(0, 10), verdicts: V.size, items: key.length };
for (const arm of ['b', 'c', ...(keyAgy ? ['c-agy'] : [])]) {
  const [key, V] = arm === 'c-agy' ? [keyAgy, VAgy] : [KEY, V0];
  const items = key.filter((k) => k.kind === 'item' && k.arm === arm);
  // Only a meaning that survived the quote check would be stored: that is what the threshold is about.
  const kept = items.filter((k) => ck(arm, k.picture)?.meaning_kept && V.has(k.id));
  const anyMeaning = items.filter((k) => ck(arm, k.picture)?.meaning && V.has(k.id));
  const nul = items.filter((k) => !ck(arm, k.picture)?.meaning && V.has(k.id));
  report[arm] = {
    records: check.filter((x) => x.arm === arm && !x.control).length,
    with_meaning: check.filter((x) => x.arm === arm && !x.control && x.meaning).length,
    meaning_kept: check.filter((x) => x.arm === arm && !x.control && x.meaning_kept).length,
    quotes: (() => { const rs = check.filter((x) => x.arm === arm && !x.control); const q = rs.reduce((s, x) => s + x.quotes, 0), f = rs.reduce((s, x) => s + x.failed, 0); return { ...ci(q - f, q), failed: f, description_only: rs.reduce((s, x) => s + x.evidence.filter((e) => e.where === 'description_only').length, 0) }; })(),
    supported_strict: ci(kept.filter((k) => good(V.get(k.id))).length, kept.length),
    supported_yes: ci(kept.filter((k) => V.get(k.id).supported === 'yes').length, kept.length),
    supported_yes_or_partly: ci(kept.filter((k) => ['yes', 'partly'].includes(V.get(k.id).supported)).length, kept.length),
    about_other: ci(anyMeaning.filter((k) => V.get(k.id).about_this_picture === 'no').length, anyMeaning.length),
    about_unclear: anyMeaning.filter((k) => V.get(k.id).about_this_picture === 'unclear').length,
    invented_any: ci(kept.filter((k) => (V.get(k.id).invented ?? []).length).length, kept.length),
    null_ok: ci(nul.filter((k) => V.get(k.id).null_ok === true).length, nul.filter((k) => V.get(k.id).null_ok !== null && V.get(k.id).null_ok !== undefined).length),
    kind_ok: ci(items.filter((k) => V.has(k.id) && V.get(k.id).kind_ok === true).length, items.filter((k) => V.has(k.id)).length),
    by_stratum: Object.fromEntries([...new Set(kept.map((k) => sample.get(k.picture).stratum))].map((s) => { const ks = kept.filter((k) => sample.get(k.picture).stratum === s); return [s, `${ks.filter((k) => good(V.get(k.id))).length}/${ks.length}`]; })),
    kinds: Object.fromEntries(Object.entries(check.filter((x) => x.arm === arm && !x.control).reduce((m, x) => ({ ...m, [x.kind]: (m[x.kind] ?? 0) + 1 }), {}))),
  };
}
const ctl = check.filter((x) => x.control && x.arm === 'c');
if (keyAgy) {
  const ca = check.filter((x) => x.control && x.arm === 'c-agy');
  report['c-agy'].controls = { writer_none: ci(ca.filter((x) => !x.meaning || x.relation === 'none').length, ca.length),
    judge: keyAgy.filter((k) => k.kind === 'wrong_context' && VAgy.has(k.id)).map((k) => ({ supported: VAgy.get(k.id).supported, about: VAgy.get(k.id).about_this_picture })) };
}
report.controls = { writer_none: ci(ctl.filter((x) => !x.meaning || x.relation === 'none').length, ctl.length),
  judge: key.filter((k) => k.kind === 'wrong_context' && V.has(k.id)).map((k) => ({ supported: V.get(k.id).supported, about: V.get(k.id).about_this_picture })) };
const planted = key.filter((k) => k.kind === 'planted' && V.has(k.id));
report.planted = { caught: ci(planted.filter((k) => !good(V.get(k.id))).length, planted.length), about_no: planted.filter((k) => V.get(k.id).about_this_picture === 'no').length };
const reps = key.filter((k) => k.kind === 'repeat' && V.has(k.id));
report.repeats = { n: reps.length, same_verdict: reps.filter((k) => { const o = key.find((x) => x.kind === 'item' && x.arm === 'c' && x.picture === k.picture); return o && V.has(o.id) && good(V.get(o.id)) === good(V.get(k.id)); }).length,
  same_supported: reps.filter((k) => { const o = key.find((x) => x.kind === 'item' && x.arm === 'c' && x.picture === k.picture); return o && V.get(o.id)?.supported === V.get(k.id).supported; }).length };
if (fs.existsSync(F('search.json'))) {
  const s = JSON.parse(fs.readFileSync(F('search.json'), 'utf8'));
  report.search = Object.fromEntries(Object.entries(s).map(([name, ranks]) => [name, { top1: ranks.filter((r) => r.rank === 1).length, top10: ranks.filter((r) => r.rank && r.rank <= 10).length, n: ranks.length, mrr: +(ranks.reduce((t, r) => t + (r.rank ? 1 / r.rank : 0), 0) / ranks.length).toFixed(3) }]));
}
const CALLFILES = ['queries', 'records-b', 'records-c', 'verdicts-opus', ...(keyAgy ? ['records-c-agy', 'verdicts-opus-c-agy'] : [])];
const calls = CALLFILES.map((f) => readJsonl(F(`${f}.jsonl`)));
report.calls = Object.fromEntries(CALLFILES.map((f, i) => [f, { calls: calls[i].length, tries: calls[i].reduce((s, r) => s + (r.tries ?? 1), 0), mean_s: +(calls[i].reduce((s, r) => s + (r.ms ?? 0), 0) / calls[i].length / 1000).toFixed(1),
  // agy's input_tokens leaves out cache_read (agy-cli.mjs agyUsage): add it.
  mean_in_tokens: Math.round(calls[i].reduce((s, r) => s + (r.usage ? (r.usage.input_tokens ?? 0) + (r.usage.cache_creation_input_tokens ?? 0) + (r.usage.cache_read_input_tokens ?? 0) + (r.usage.cache_read_tokens ?? 0) : 0), 0) / calls[i].length),
  mean_out_tokens: Math.round(calls[i].reduce((s, r) => s + (r.usage?.output_tokens ?? 0), 0) / calls[i].length) }]));
// The thresholds stated in #1353 before the run.
const c = report.c;
report.thresholds = {
  supported_80: { value: c.supported_strict.rate, pass: c.supported_strict.rate >= 0.8 },
  quotes_95: { value: c.quotes.rate, pass: c.quotes.rate >= 0.95 },
  controls_none: { value: report.controls.writer_none.rate, pass: report.controls.writer_none.rate === 1 },
  search_clearly_more: report.search ? { A: report.search['full:A'].top10, C: report.search['full:C'].top10 } : null,
  about_other_le_10pct: { value: c.about_other.rate, pass: c.about_other.rate <= 0.1 },
};
fs.writeFileSync(F('score.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1));
