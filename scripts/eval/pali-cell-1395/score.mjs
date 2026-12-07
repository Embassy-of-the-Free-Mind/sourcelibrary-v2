#!/usr/bin/env node
// v3#1395: what paired-arm.mjs score does not give for the Pali translation cell test: the one-page-per-book view,
// the paired sign test of each cheaper arm against Opus (the brief's rule), the two judges' agreement and whether the
// second-family judge reverses a direction, defects per 1,000 words of the judged English by both severity scales
// (route-judge cosmetic | misleads | wrong_text; the adopted rubric critical | major | minor), the controls, and
// dollars per 1,000 usable pages priced as #1380 priced them (plan fee x share of the week, never "free").
//
// PRIOR ART: scripts/eval/route-judge-6740/paired-arm.mjs score (accept / wrong_text k/n with Wilson and by-book
//   intervals, controls, noise floor: run it too, this does not repeat it); scripts/eval/capacity-1380/capacity.mjs
//   (the cost formula, fee and conversions copied from there with their values); route-judge-6740/defect-rate.py
//   (defects per 1,000 words over the whole evidence store, not one test's arms side by side).
//
//   node scripts/eval/pali-cell-1395/score.mjs --res=RESULTS_DIR --run=RUN   -> RESULTS_DIR/cell-score.json + table
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { makeRng } from '../lib/paired-stats.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const RES = arg('res'), RUN = arg('run');
const ARMS = ['opus', 'sonnet', 'agy'], ALL = [...ARMS, 'stored'];
const readMaybeGz = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : fs.existsSync(`${f}.gz`) ? zlib.gunzipSync(fs.readFileSync(`${f}.gz`)).toString('utf8') : null);
const jsonl = (f) => (readMaybeGz(f) ?? '').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const key = JSON.parse(readMaybeGz(path.join(RES, 'key.json')));
const packet = JSON.parse(readMaybeGz(path.join(RES, 'packet.json')));
const textOf = new Map(packet.items.map((x) => [x.id, x.text]));
const verdicts = (j) => new Map(jsonl(path.join(RES, `verdicts-${j}.jsonl`)).filter((r) => r.verdict).map((r) => [r.id, r.verdict]));
const VO = verdicts('opus'), VA = verdicts('agy');
const words = (t) => (String(t || '').match(/\S+/g) ?? []).length;

// ---- stats ----
function wilson(k, n, z = 1.96) {
  if (!n) return [null, null];
  const p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [+((c - m) / d).toFixed(3), +((c + m) / d).toFixed(3)];
}
/** Exact two-sided sign test on discordant counts a vs b. */
function signTest(a, b) {
  const n = a + b; if (!n) return 1;
  const k = Math.min(a, b); let p = 0, c = 1;
  for (let i = 0; i <= n; i++) { if (i <= k) p += c; c = c * (n - i) / (i + 1); }
  return +Math.min(1, (2 * p) / 2 ** n).toFixed(4);
}
const rnd = makeRng(1395); // the shared seeded generator (#5373: never a hand-written LCG)
/** 95% bootstrap over BOOKS of sum(num)/sum(den), rows carrying book_id. */
function bootRatio(rows, num, den, B = 2000) {
  const books = [...new Set(rows.map((r) => r.book_id))];
  const by = new Map(books.map((b) => [b, rows.filter((r) => r.book_id === b)]));
  const xs = [];
  for (let i = 0; i < B; i++) {
    let N = 0, D = 0;
    for (let j = 0; j < books.length; j++) for (const r of by.get(books[Math.floor(rnd() * books.length)])) { N += num(r); D += den(r); }
    if (D) xs.push(N / D);
  }
  xs.sort((a, b) => a - b);
  return [xs[Math.floor(0.025 * xs.length)], xs[Math.floor(0.975 * xs.length)]];
}
const kappa = (pairs) => {
  const n = pairs.length; if (!n) return null;
  const po = pairs.filter(([a, b]) => a === b).length / n;
  const pa = pairs.filter(([a]) => a).length / n, pb = pairs.filter(([, b]) => b).length / n;
  const pe = pa * pb + (1 - pa) * (1 - pb);
  return pe === 1 ? null : +((po - pe) / (1 - pe)).toFixed(3);
};

// ---- arms ----
const items = key.filter((k) => k.kind === 'item');
const arms = {};
for (const arm of ALL) {
  const ks = items.filter((k) => k.route === arm && VO.has(k.id));
  const rows = ks.map((k) => {
    const v = VO.get(k.id), d = v.defects ?? [];
    const c = (f, val) => d.filter((x) => x[f] === val).length;
    return { id: k.id, page_id: k.page_id, book_id: k.book_id, second: !!k.second, accept: v.accept === true, fidelity: v.fidelity, words: words(textOf.get(k.id)),
      cosmetic: c('severity', 'cosmetic'), misleads: c('severity', 'misleads'), wrong_text: c('severity', 'wrong_text'),
      critical: c('severity_v2', 'critical'), major: c('severity_v2', 'major'), minor: c('severity_v2', 'minor'),
      sure_critical: d.filter((x) => x.severity_v2 === 'critical' && x.sure === true).length };
  });
  const acc = rows.filter((r) => r.accept).length, first = rows.filter((r) => !r.second);
  const W = rows.reduce((a, r) => a + r.words, 0);
  const rate = (sev) => ({ count: rows.reduce((a, r) => a + r[sev], 0), per_1k: W ? +((1000 * rows.reduce((a, r) => a + r[sev], 0)) / W).toFixed(2) : null,
    ci95_by_book: W ? bootRatio(rows, (r) => r[sev], (r) => r.words / 1000).map((x) => +x.toFixed(2)) : null });
  arms[arm] = {
    n: rows.length, books: new Set(rows.map((r) => r.book_id)).size, accept: `${acc}/${rows.length}`, accept_share: rows.length ? +(acc / rows.length).toFixed(3) : null,
    accept_wilson: wilson(acc, rows.length), accept_ci95_by_book: rows.length ? bootRatio(rows, (r) => +r.accept, () => 1).map((x) => +x.toFixed(3)) : null,
    one_page_per_book: `${first.filter((r) => r.accept).length}/${first.length}`,
    wrong_text_pages: `${rows.filter((r) => r.wrong_text).length}/${rows.length}`,
    sure_critical_pages: `${rows.filter((r) => r.sure_critical).length}/${rows.length}`,
    mean_fidelity: rows.length ? +(rows.reduce((a, r) => a + (r.fidelity || 0), 0) / rows.length).toFixed(2) : null,
    words: W, median_words: rows.length ? rows.map((r) => r.words).sort((a, b) => a - b)[Math.floor(rows.length / 2)] : null,
    per_1k_words: Object.fromEntries(['cosmetic', 'misleads', 'wrong_text', 'critical', 'major', 'minor'].map((s) => [s, rate(s)])),
    rows,
  };
}

// ---- paired against Opus, the Opus judge (the rule's first half) ----
const acceptOf = (V, arm, page) => { const k = items.find((x) => x.route === arm && x.page_id === page); return k && V.has(k.id) ? V.get(k.id).accept === true : null; };
const pages = [...new Set(items.map((k) => k.page_id))];
const bookOf = new Map(items.map((k) => [k.page_id, k.book_id]));
function paired(V, arm, onPages = pages) {
  let a = 0, b = 0, n = 0, both = 0;
  const byBook = new Map();
  for (const p of onPages) {
    const x = acceptOf(V, arm, p), o = acceptOf(V, 'opus', p);
    if (x == null || o == null) continue;
    n++; if (x && o) both++;
    if (x && !o) a++; if (!x && o) b++;
    const bb = byBook.get(bookOf.get(p)) ?? { d: 0 }; bb.d += (x ? 1 : 0) - (o ? 1 : 0); byBook.set(bookOf.get(p), bb);
  }
  // By book: the sign of each book's summed difference (the book is the unit where a book gave two pages).
  const ba = [...byBook.values()].filter((v) => v.d > 0).length, bbk = [...byBook.values()].filter((v) => v.d < 0).length;
  return { pages: n, arm_only: a, opus_only: b, both, p_sign: signTest(a, b), books_arm_better: ba, books_opus_better: bbk, p_sign_by_book: signTest(ba, bbk) };
}
const vsOpus = Object.fromEntries(['sonnet', 'agy', 'stored'].map((arm) => [arm, paired(VO, arm)]));

// ---- second-family judge ----
const judgeAgree = (() => {
  const real = key.filter((k) => VA.has(k.id) && VO.has(k.id));
  const pairs = real.map((k) => [VO.get(k.id).accept === true, VA.get(k.id).accept === true]);
  const byArm = Object.fromEntries(ARMS.map((arm) => { const ks = real.filter((k) => k.route === arm && k.kind === 'item');
    return [arm, { n: ks.length, same: ks.filter((k) => VO.get(k.id).accept === VA.get(k.id).accept).length, opus_accepts: ks.filter((k) => VO.get(k.id).accept).length, agy_accepts: ks.filter((k) => VA.get(k.id).accept).length }]; }));
  return { items: real.length, same: pairs.filter(([a, b]) => a === b).length, kappa: kappa(pairs),
    opus_yes_agy_no: pairs.filter(([a, b]) => a && !b).length, opus_no_agy_yes: pairs.filter(([a, b]) => !a && b).length, by_arm: byArm,
    wrong_page_controls: key.filter((k) => k.kind === 'wrong_page' && VA.has(k.id)).map((k) => ({ route: k.route, agy_accept: VA.get(k.id).accept })) };
})();
// The rule's second half: on the pages the agy judge read for every arm (the Opus-discordant pages), the same paired count.
let agyPick = null; try { agyPick = JSON.parse(fs.readFileSync(path.join(RES, 'agy-pick.json'), 'utf8')); } catch {}
const discPages = agyPick?.discordant_pages ?? [];
const secondFamily = Object.fromEntries(['sonnet', 'agy'].map((arm) => [arm, { opus_judge: paired(VO, arm, discPages), agy_judge: paired(VA, arm, discPages) }]));

// ---- controls ----
const ctl = (kind, caught) => Object.fromEntries(ALL.map((arm) => { const ks = key.filter((k) => k.kind === kind && k.route === arm && VO.has(k.id)); return [arm, `${ks.filter((k) => caught(VO.get(k.id), k)).length}/${ks.length}`]; }));
const plantedCaught = (v) => v.accept === false || (v.defects ?? []).some((d) => ['T1', 'T9'].includes(d.class) || /omit|missing|dropp|left out|skipp/i.test(String(d.what ?? '')));
const repeats = key.filter((k) => k.kind === 'repeat' && VO.has(k.id) && VO.has(k.repeat_of));
const controls = {
  wrong_page_rejected: ctl('wrong_page', (v) => v.accept === false),
  planted_cut_caught: ctl('planted', plantedCaught),
  planted_cut_rejected: ctl('planted', (v) => v.accept === false),
  repeats_same_accept: `${repeats.filter((k) => VO.get(k.id).accept === VO.get(k.repeat_of).accept).length}/${repeats.length}`,
  repeats_fidelity_abs_diff: repeats.map((k) => Math.abs((VO.get(k.id).fidelity ?? 0) - (VO.get(k.repeat_of).fidelity ?? 0))),
};

// ---- cost: #1380's conversion (capacity.mjs, results/capacity.json 2026-11-30) ----
const FEE_WEEK = 46.15; // $200 a month / 4.33 weeks, a Claude Max or an agy plan (capacity.mjs FEE_WEEK)
const PER_POINT = { lo: 13.4, mid: 20.8014, hi: 24.9617 }; // list $ per Claude weekly point (#1380 measured 20.80; ops history low 13.4)
const AGY_PER_REQ = { mid: 4.98e-6, hi: 9.6e-6 }; // week per Flash-low request (#1380 measured; 10-27 cross-day)
const calls = Object.fromEntries(ARMS.map((arm) => [arm, jsonl(path.join(RUN, 'tr', arm, 'calls.jsonl')).filter((c) => !c.cls)]));
const cost = {};
for (const arm of ARMS) {
  const cs = calls[arm], s = arms[arm].accept_share, [slo, shi] = arms[arm].accept_wilson;
  let pts, ptsLo, ptsHi, basis;
  if (arm === 'agy') {
    // This run's own reading: milo's weekly /quota before and after the agy writer arm (RUN/stages.jsonl). The pool is
    // shared with other boxes and the meter lags, so it bounds the range and is not the estimate.
    const st = jsonl(path.join(RUN, 'stages.jsonl')).filter((r) => r.arm === 'agy' && r.meters?.agy?.weekly != null);
    const drop = st.length >= 2 ? st[0].meters.agy.weekly - st.at(-1).meters.agy.weekly : null;
    const own = drop > 0 ? drop / cs.length : null;
    pts = AGY_PER_REQ.mid * 100; ptsLo = pts; ptsHi = Math.max(AGY_PER_REQ.hi, own ?? 0) * 100;
    basis = `${cs.length} calls, 1 request each; ${AGY_PER_REQ.mid} of a week per request (#1380), up to ${AGY_PER_REQ.hi} (2026-10-27)${own ? ` and this run's own milo drop ${(drop * 100).toFixed(3)} points over ${cs.length} requests = ${own.toExponential(2)} a request (shared pool, lagging meter)` : ''}`;
  } else {
    const usd = cs.reduce((a, c) => a + (c.usage?.list_cost_usd ?? 0), 0) / cs.length;
    pts = usd / PER_POINT.mid; ptsLo = usd / PER_POINT.hi; ptsHi = usd / PER_POINT.lo;
    basis = `${cs.length} calls, list $${usd.toFixed(4)} a page (the CLI's own cost), $${PER_POINT.mid.toFixed(2)} a weekly point (#1380; range ${PER_POINT.lo}-${PER_POINT.hi.toFixed(2)})`;
  }
  const per1k = (p, sh) => (p && sh > 0 ? +(FEE_WEEK * (p / 100) / sh * 1000).toFixed(2) : null);
  cost[arm] = { points_per_page: +pts.toExponential(3), usd_per_1k_usable: per1k(pts, s), range: [per1k(ptsLo, shi), per1k(ptsHi, slo)], usable_per_week: Math.round((100 / pts) * s), basis };
}

const out = { at: new Date().toISOString(), judge: 'claude -p --model opus (the judge is Opus; Opus is also an arm)', second_judge: 'agy gemini-3.8-flash-low (the agy arm\'s own model)',
  arms: Object.fromEntries(Object.entries(arms).map(([k, v]) => [k, { ...v, rows: undefined }])), vs_opus: vsOpus, second_family: secondFamily, judge_agreement: judgeAgree, controls, cost };
fs.writeFileSync(path.join(RES, 'cell-score.json'), JSON.stringify(out, null, 1));
fs.writeFileSync(path.join(RES, 'cell-rows.jsonl'), Object.entries(arms).flatMap(([arm, v]) => v.rows.map((r) => JSON.stringify({ arm, ...r }))).join('\n') + '\n');
for (const a of ALL) { const x = arms[a]; console.log(`${a.padEnd(7)} accept ${x.accept} ${JSON.stringify(x.accept_wilson)} by-book ${JSON.stringify(x.accept_ci95_by_book)} 1/book ${x.one_page_per_book}  wrong_text pages ${x.wrong_text_pages}  /1k: wt ${x.per_1k_words.wrong_text.per_1k} ml ${x.per_1k_words.misleads.per_1k} cos ${x.per_1k_words.cosmetic.per_1k} | crit ${x.per_1k_words.critical.per_1k} maj ${x.per_1k_words.major.per_1k} min ${x.per_1k_words.minor.per_1k}`); }
console.log('vs opus', JSON.stringify(vsOpus));
console.log('second family', JSON.stringify(secondFamily));
console.log('judges', JSON.stringify({ ...judgeAgree, wrong_page_controls: judgeAgree.wrong_page_controls }));
console.log('controls', JSON.stringify(controls));
console.log('cost', JSON.stringify(cost, null, 1));

// ---- router evidence: the score.json shape build.py reads (eu-agy-translate-7263.score.json), the Opus judge only.
// Routes named as the cell lists them; Sonnet has no translation stage in rules.json and is kept here only.
const ROUTE = { opus: 'opus-cli@1', agy: 'agy-flash-low@1', sonnet: 'sonnet-cli@1', stored: 'stored' };
const ev = { generated_by: 'scripts/eval/pali-cell-1395/score.mjs (job pali-cell-1395, #1395)',
  judge: 'claude -p --model opus, page.jpg opened (Read), stored OCR beside it; route-judge judgePrompt translation form + the severity-rubric note; blind (opaque ids). The judge is Opus and Opus is an arm.',
  cells: { 'pali-tr': { task: 'translation', lang: 'Pali', routes: {} } } };
for (const arm of ALL) {
  const rows = arms[arm].rows, cl = {};
  for (const k of items.filter((x) => x.route === arm && VO.has(x.id))) for (const c of new Set((VO.get(k.id).defects ?? []).map((d) => String(d.class || '').toUpperCase().match(/^[IOTDE]\d+/)?.[0] ?? 'E2'))) cl[c] = (cl[c] ?? 0) + 1;
  ev.cells['pali-tr'].routes[ROUTE[arm]] = { n: rows.length, books: arms[arm].books, accept: arms[arm].accept, wrong_text_pages: arms[arm].wrong_text_pages,
    classes_k_of_n: Object.fromEntries(Object.entries(cl).sort((a, b) => b[1] - a[1]).map(([c, k]) => [c, `${k}/${rows.length}`])),
    per_1k_words: Object.fromEntries(Object.entries(arms[arm].per_1k_words).map(([s, v]) => [s, v.per_1k])), words: arms[arm].words,
    note: arm === 'stored' ? 'the served English before this test (mostly gemini-3.1-flash-lite); not a route' : 'one page a call through claude-translate.mjs read (the live lane runs Opus 10 a call); every drawn page counts' };
}
const EV = arg('evidence');
if (EV) { fs.writeFileSync(EV, JSON.stringify(ev, null, 1) + '\n'); console.log(`wrote ${EV}`); }
