#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/paired-arm.mjs score (accept and wrong_text k/n with Wilson and by-book
//   intervals, controls, repeats; run beside this one) and defect-rate.py (rates per 1,000 words under the #6740 rule,
//   from its own rows inventory and rules.json router cells; it does not take this run's pre-registered rule: one
//   shared per-page denominator, the 1/3 severity weights, the margin and the serious-page test). This file applies
//   the rule written in scripts/eval/experiments/2026-12-08-haiku-translation-1958.md before the first judge call.
//
//   node scripts/eval/haiku-translation-1958/score.mjs --out=DIR   (DIR holds key.json, packet.json, verdicts-opus.jsonl)
// Writes DIR/scores.json and prints the tables. No model calls, no database.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { makeRng } from '../lib/paired-stats.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const OUT = arg('out');
const rd = (f) => { const p = path.join(OUT, f); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : zlib.gunzipSync(fs.readFileSync(p + '.gz')).toString('utf8'); };
const key = JSON.parse(rd('key.json'));
const text = new Map(JSON.parse(rd('packet.json')).items.map((x) => [x.id, x.text]));
const V = new Map();
for (const l of rd('verdicts-opus.jsonl').split('\n').filter(Boolean)) { const r = JSON.parse(l); if (r.verdict) V.set(r.id, r.verdict); }

export const W = { cosmetic: 0, misleads: 1, wrong_text: 3 };
const words = (t) => String(t || '').replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length;
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0; };
// Kinds a reader would name (the brief's list), from the taxonomy classes.
export const KIND = (c) => (/^(O6|T8|O8|T7)$/.test(c) ? 'meaning changed' : /^(T9|O5|T1|O12|T13|O18)$/.test(c) ? 'omitted' : /^(O1|O3|T10|O4|T5)$/.test(c) ? 'invented or added' : /^O7$/.test(c) ? 'names and numbers' : /^(T16|T2|T12|O9)$/.test(c) ? 'register and form' : /^(I\d|T4|T14|T17|T3)$/.test(c) ? 'wrong page or wrapper' : 'other');
const LOADED = /\b(god|lord|spirit|soul|sin|grace|church|faith|stone|mercury|sulphur|salt|elixir|tincture|philosoph)/i;

const pageScore = (k) => {
  const v = V.get(k.judged_as); if (!v) return null;
  const ds = (v.defects || []).filter((d) => W[d.severity] != null);
  return { accept: v.accept, fidelity: Number(v.fidelity), w: ds.reduce((s, d) => s + W[d.severity], 0), serious: ds.some((d) => d.severity === 'wrong_text'), ds };
};
const items = key.filter((k) => k.kind === 'item');
// The page's English length: the median over the arms judged on that page (rule §2), the same for every arm.
const den = new Map();
for (const [pid, ks] of Object.entries(Object.groupBy(items, (k) => k.page_id))) den.set(pid, median(ks.map((k) => words(text.get(k.judged_as)))));
const S = new Map(items.map((k) => [k.id, { ...k, ...pageScore(k), words: den.get(k.page_id) }]).filter(([, x]) => x.accept != null));

const LIVE = ['incumbent', 'hydrogen-low'];
const routeIs = (r, want) => (Array.isArray(want) ? want.includes(r) : r === want);
function compare(arm, comp, filter) {
  const by = new Map();
  for (const x of S.values()) if (filter(x)) (by.get(x.page_id) ?? by.set(x.page_id, {}).get(x.page_id))[routeIs(x.route, arm) ? 'a' : routeIs(x.route, comp) ? 'c' : 'z'] = x;
  const pairs = [...by.values()].filter((p) => p.a && p.c);
  if (!pairs.length) return null;
  const rate = (ps, s) => (1000 * ps.reduce((t, p) => t + p[s].w, 0)) / Math.max(1, ps.reduce((t, p) => t + p.a.words, 0));
  const ra = rate(pairs, 'a'), rc = rate(pairs, 'c');
  // 90% by-book bootstrap of the difference (rule §2).
  const books = Object.values(Object.groupBy(pairs, (p) => p.a.book_id));
  const rng = makeRng(1958), diffs = [];
  for (let b = 0; b < 2000; b++) { const ps = []; for (let i = 0; i < books.length; i++) ps.push(...books[Math.floor(rng() * books.length)]); diffs.push(rate(ps, 'a') - rate(ps, 'c')); }
  diffs.sort((x, y) => x - y);
  const lo = diffs[Math.floor(0.05 * diffs.length)], hi = diffs[Math.floor(0.95 * diffs.length)];
  const margin = Math.max(1.0, 0.2 * rc);
  const sa = pairs.filter((p) => p.a.serious).length, sc = pairs.filter((p) => p.c.serious).length;
  const n = pairs.length;
  const verdict = n < 20 ? 'too few to decide' : ra - rc <= margin && sa <= sc ? 'MEETS' : lo > margin || sa - sc >= 3 ? 'FAILS' : 'NOT SHOWN';
  const better = hi < 0 ? 'better' : lo > 0 ? 'worse' : 'not shown different';
  const sevRate = (s, sev) => +((1000 * pairs.reduce((t, p) => t + p[s].ds.filter((d) => d.severity === sev).length, 0)) / Math.max(1, pairs.reduce((t, p) => t + p.a.words, 0))).toFixed(2);
  return {
    n, books: books.length, words: pairs.reduce((t, p) => t + p.a.words, 0),
    rate: { arm: +ra.toFixed(2), comp: +rc.toFixed(2) }, diff: +(ra - rc).toFixed(2), diff_ci90: [+lo.toFixed(2), +hi.toFixed(2)], margin: +margin.toFixed(2),
    misleads_per_1000: { arm: sevRate('a', 'misleads'), comp: sevRate('c', 'misleads') }, wrong_text_per_1000: { arm: sevRate('a', 'wrong_text'), comp: sevRate('c', 'wrong_text') },
    serious_pages: { arm: sa, comp: sc }, accepted: { arm: pairs.filter((p) => p.a.accept).length, comp: pairs.filter((p) => p.c.accept).length },
    accept_only: { arm: pairs.filter((p) => p.a.accept && !p.c.accept).length, comp: pairs.filter((p) => !p.a.accept && p.c.accept).length },
    fidelity: { arm: +(pairs.reduce((t, p) => t + p.a.fidelity, 0) / n).toFixed(2), comp: +(pairs.reduce((t, p) => t + p.c.fidelity, 0) / n).toFixed(2) },
    verdict, vs_comp: better,
    comp_engines: Object.fromEntries(Object.entries(Object.groupBy(pairs, (p) => p.c.engine || p.c.route)).map(([e, ps]) => [e, ps.length])),
  };
}

const langs = [...new Set(items.map((k) => k.lang))].sort();
const out = { rule: 'scripts/eval/experiments/2026-12-08-haiku-translation-1958.md §2', weights: W, judged: S.size, items: items.length, by_language: {}, pooled: {}, by_cell: {} };
const pairsWanted = [['haiku', LIVE, 'haiku_vs_live'], ['haiku', 'flash-lite', 'haiku_vs_lite'], ['flash-lite', LIVE, 'lite_vs_live'], ['sonnet', 'hydrogen-low', 'sonnet_vs_live'], ['sonnet', 'flash-lite', 'sonnet_vs_lite'], ['haiku', 'sonnet', 'haiku_vs_sonnet'], ['opus', 'hydrogen-low', 'opus_vs_live'], ['haiku', 'opus', 'haiku_vs_opus'], ['sonnet', 'opus', 'sonnet_vs_opus']];
for (const L of langs) { out.by_language[L] = {}; for (const [a, c, name] of pairsWanted) { const r = compare(a, c, (x) => x.lang === L); if (r) out.by_language[L][name] = r; } }
for (const [a, c, name] of pairsWanted) { out.pooled[name] = compare(a, c, () => true); }
for (const cell of ['panel', 'new', 'rr']) { out.by_cell[cell] = {}; for (const [a, c, name] of pairsWanted) { const r = compare(a, c, (x) => x.cell === cell); if (r) out.by_cell[cell][name] = r; } }
// The opening table (inbox note 2026-12-08 15:20Z): every arm's own rate per language and cell, 90% by-book interval.
// Rates are comparable across arms only inside one cell (the panel carries all five arms on the same pages).
function armRate(xs) {
  const rate = (ys) => (1000 * ys.reduce((t, x) => t + x.w, 0)) / Math.max(1, ys.reduce((t, x) => t + x.words, 0));
  const books = Object.values(Object.groupBy(xs, (x) => x.book_id)), rng = makeRng(58), bs = [];
  for (let b = 0; b < 2000; b++) { const ys = []; for (let i = 0; i < books.length; i++) ys.push(...books[Math.floor(rng() * books.length)]); bs.push(rate(ys)); }
  bs.sort((a, b) => a - b);
  return { n: xs.length, rate: +rate(xs).toFixed(2), ci90: [+bs[Math.floor(0.05 * bs.length)].toFixed(2), +bs[Math.floor(0.95 * bs.length)].toFixed(2)], serious: xs.filter((x) => x.serious).length, accepted: xs.filter((x) => x.accept).length,
    engines: Object.fromEntries(Object.entries(Object.groupBy(xs, (x) => x.engine || x.route)).map(([e, ys]) => [e, ys.length])) };
}
out.arm_rates = {};
for (const cell of ['panel', 'new', 'rr', 'all']) {
  out.arm_rates[cell] = {};
  const inCell = [...S.values()].filter((x) => cell === 'all' || x.cell === cell);
  for (const L of [...langs, 'POOLED']) {
    const xs = inCell.filter((x) => L === 'POOLED' || x.lang === L); if (!xs.length) continue;
    out.arm_rates[cell][L] = Object.fromEntries(Object.entries(Object.groupBy(xs, (x) => x.route)).map(([r, ys]) => [r, armRate(ys)]));
  }
}

// Incumbent by engine (new pages).
out.incumbent_by_engine = {};
for (const [eng, xs] of Object.entries(Object.groupBy([...S.values()].filter((x) => x.route === 'incumbent'), (x) => x.engine))) out.incumbent_by_engine[eng] = compare('haiku', 'incumbent', (x) => (x.route === 'incumbent' ? x.engine === eng : xs.some((y) => y.page_id === x.page_id)));

// Defect kinds per arm (misleads + wrong_text), per 1,000 words, pooled and per language.
out.kinds = {};
for (const route of [...new Set([...S.values()].map((x) => x.route))]) {
  const xs = [...S.values()].filter((x) => x.route === route), wd = xs.reduce((t, x) => t + x.words, 0);
  const k = {}; let loaded = 0;
  for (const x of xs) for (const d of x.ds) if (d.severity !== 'cosmetic') { const kk = KIND(d.class); k[kk] ??= { misleads: 0, wrong_text: 0 }; k[kk][d.severity]++; if (LOADED.test(`${d.quote} ${d.what}`)) loaded++; }
  out.kinds[route] = { pages: xs.length, words: wd, per_1000: Object.fromEntries(Object.entries(k).map(([kk, v]) => [kk, { misleads: +((1000 * v.misleads) / wd).toFixed(2), wrong_text: +((1000 * v.wrong_text) / wd).toFixed(2), count: v.misleads + v.wrong_text }])), loaded_term_defects: loaded };
}

// Controls.
const ver = (k) => V.get(k.judged_as);
const wp = key.filter((k) => k.kind === 'wrong_page' && ver(k));
out.controls = { wrong_page: { caught: wp.filter((k) => !ver(k).accept).length, n: wp.length, by_route: Object.fromEntries(Object.entries(Object.groupBy(wp, (k) => k.route)).map(([r, ks]) => [r, `${ks.filter((k) => !ver(k).accept).length}/${ks.length}`])) } };
const fold = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const caught = (k) => {
  const v = ver(k); if (!v) return null;
  const ds = (v.defects || []).filter((d) => d.severity !== 'cosmetic');
  const p = k.plant;
  if (p.kind === 'drop') return ds.some((d) => /^(T9|O5|T1|O12)$/.test(d.class) || /omit|drop|missing|left out/i.test(d.what || ''));
  const tok = fold(p.planted).split(' ').filter((w) => w.length > 2 || /\d/.test(w));
  return ds.some((d) => { const q = fold(d.quote); return tok.some((w) => q.includes(w)) && (p.kind !== 'negate' || q.includes('not')); });
};
const pl = key.filter((k) => k.kind === 'planted' && ver(k));
out.controls.planted = { caught: pl.filter(caught).length, rejected: pl.filter((k) => !ver(k).accept).length, n: pl.length, by_kind: Object.fromEntries(Object.entries(Object.groupBy(pl, (k) => k.plant.kind)).map(([kk, ks]) => [kk, `${ks.filter(caught).length}/${ks.length}`])) };
const rp = key.filter((k) => k.kind === 'repeat' && ver(k) && S.has(k.repeat_of));
out.controls.repeats = { n: rp.length, accept_agree: rp.filter((k) => ver(k).accept === S.get(k.repeat_of).accept).length, serious_agree: rp.filter((k) => (ver(k).defects || []).some((d) => d.severity === 'wrong_text') === S.get(k.repeat_of).serious).length,
  mean_abs_weighted_diff_per_1000: +(rp.reduce((t, k) => t + Math.abs((ver(k).defects || []).reduce((s, d) => s + (W[d.severity] ?? 0), 0) - S.get(k.repeat_of).w) * 1000 / Math.max(1, S.get(k.repeat_of).words), 0) / Math.max(1, rp.length)).toFixed(2) };
out.controls.passes_rule = out.controls.wrong_page.n > 0 && out.controls.wrong_page.caught / out.controls.wrong_page.n >= 0.9 && out.controls.planted.n > 0 && out.controls.planted.caught / out.controls.planted.n >= 0.75;

// The second judge (Sonnet, thinking off) on every arm of a panel subsample: agreement with Opus, and whether the Opus
// arm ranks the same under a judge that is not Opus (self-preference check).
const f2 = ['verdicts-sonnet.jsonl', 'verdicts-sonnet.jsonl.gz'].find((f) => fs.existsSync(path.join(OUT, f)));
if (f2) {
  const V2 = new Map();
  for (const l of rd('verdicts-sonnet.jsonl').split('\n').filter(Boolean)) { const r = JSON.parse(l); if (r.verdict) V2.set(r.id, r.verdict); }
  const both = [...S.values()].filter((x) => V2.has(x.judged_as));
  const w2 = (x) => (V2.get(x.judged_as).defects || []).reduce((t, d) => t + (W[d.severity] ?? 0), 0);
  const ser2 = (x) => (V2.get(x.judged_as).defects || []).some((d) => d.severity === 'wrong_text');
  const per = {};
  for (const [r, xs] of Object.entries(Object.groupBy(both, (x) => x.route))) {
    const wd = xs.reduce((t, x) => t + x.words, 0);
    per[r] = { n: xs.length, opus_rate: +((1000 * xs.reduce((t, x) => t + x.w, 0)) / wd).toFixed(2), sonnet_rate: +((1000 * xs.reduce((t, x) => t + w2(x), 0)) / wd).toFixed(2),
      opus_accepted: xs.filter((x) => x.accept).length, sonnet_accepted: xs.filter((x) => V2.get(x.judged_as).accept).length };
  }
  const rank = (k) => Object.entries(per).sort((a, b) => a[1][k] - b[1][k]).map(([r]) => r);
  out.second_judge = { n: both.length, pages: new Set(both.map((x) => x.page_id)).size,
    accept_agree: both.filter((x) => x.accept === V2.get(x.judged_as).accept).length, serious_agree: both.filter((x) => x.serious === ser2(x)).length,
    by_route: per, rank_by_opus_judge: rank('opus_rate'), rank_by_sonnet_judge: rank('sonnet_rate') };
}

fs.writeFileSync(path.join(OUT, 'scores.json'), JSON.stringify(out, null, 1));
const row = (L, name, r) => r && console.log([L, name, r.n, r.rate.arm, r.rate.comp, r.diff, `[${r.diff_ci90}]`, r.margin, `${r.serious_pages.arm}/${r.serious_pages.comp}`, `${r.accepted.arm}/${r.accepted.comp}`, r.verdict, r.vs_comp].join('\t'));
console.log('lang\tcompare\tn\trateA\trateC\tdiff\tci90\tmargin\tserious A/C\taccept A/C\tverdict\tdirection');
for (const L of langs) for (const [, , name] of pairsWanted) row(L, name, out.by_language[L][name]);
for (const [, , name] of pairsWanted) row('POOLED', name, out.pooled[name]);
console.log(JSON.stringify(out.controls));
if (out.second_judge) console.log(JSON.stringify(out.second_judge));
for (const L of Object.keys(out.arm_rates.panel || {})) console.log('panel', L, Object.entries(out.arm_rates.panel[L]).map(([r, a]) => `${r} ${a.rate} [${a.ci90}] n${a.n} s${a.serious}`).join(' | '));
