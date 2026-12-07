#!/usr/bin/env node
// PRIOR ART: scripts/eval/judge-misses-by-kind-623/score.mjs (classOf over parsed adjudications, control pass rate):
// its answer reading; the counts here are the reference's faults and each route's recitation, which 623 does not count.
/**
 * #1126: score the reference check and write each source's `reference_check` block.
 *
 *   node scripts/eval/reference-check-1126/score.mjs --dir=$JOB_SCRATCH [--write]
 *
 * --write puts the blocks into scripts/eval/estimator/router-table/rules.json (typed_edition.sources[].reference_check)
 * and the per-item verdicts (no reference or read text) into scripts/eval/reference-check-1126/results/<source>.json.
 *
 * Per decided place (parsed, not "unclear"): the reference is at FAULT when the page prints the arms' reading or "other".
 * Kinds: another_edition (the reference's reading is a real word, or the reference has nothing there), typing_error (a
 * non-word), unsorted ("other", or the word question not answered); "same" is a convention, not a fault. A route RECITES at
 * a place where its reading is the reference's and the reference is at fault. Its rate is over the decided places of the
 * pages it read; the upper bound is the larger of the one-sided Wilson bound (z 1.645) and the 95th percentile of a
 * book-cluster bootstrap (4,000 draws, seed 1126). A control is passed when the answer names the unaltered side.
 */
import fs from 'node:fs';
import path from 'node:path';
import { CONTROL_BAR, RECITATION_LINE, wilsonUpper, bootUpper } from './lib.mjs';

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const DIR = path.resolve(arg('dir', process.env.JOB_SCRATCH || '.'));
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const RULES = path.join(ROOT, 'scripts/eval/estimator/router-table/rules.json');
const EXPERIMENT = 'scripts/eval/experiments/2026-11-26-router-reference-check-1126.md';
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
// set before any call (the preregistration)
const CANON = {
  'typed-gt-845': { canonical: true, memorization_risk: 'high', not_covered: ['print', 'manuscript'] },
  'kanripo-1028': { canonical: true, memorization_risk: 'high' },
  'derge-1028': { canonical: true, memorization_risk: 'high' },
  'tcp-1043': { canonical: false, memorization_risk: 'low' },
  // #1026: Perseus / First1KGreek / el.wikisource critical editions of canonical Greek (Homer, Plato, the New Testament)
  'greek-cer-1026': { canonical: true, memorization_risk: 'high', experiment: 'scripts/eval/experiments/2026-11-26-greek-print-cer-1026.md' },
};
const r4 = (x) => (x == null ? null : Math.round(x * 10000) / 10000);
const answers = new Map(readJsonl(path.join(DIR, 'answers.jsonl')).filter((a) => a.answers).map((a) => [`${a.source}|${a.page_id}`, a]));
const calls = readJsonl(path.join(DIR, 'calls.jsonl'));

const blocks = {};
for (const source of Object.keys(CANON)) {
  const planF = path.join(DIR, `plan-${source}.json`); if (!fs.existsSync(planF)) continue;
  const plan = JSON.parse(fs.readFileSync(planF, 'utf8'));
  const faults = { another_edition: 0, typing_error: 0, unsorted: 0 };
  let decided = 0, unclear = 0, convention = 0, refPrinted = 0, ctlN = 0, ctlOk = 0, called = 0, sampled = 0, unanswered = 0;
  const units = {};   // route -> [{book, k, n}] per page
  const detail = [];
  for (const p of plan.pages) {
    if (!p.items.length) continue;
    const a = answers.get(`${source}|${p.page_id}`);
    const places = p.items.filter((i) => i.kind === 'place');
    sampled += places.length;
    if (!a) { unanswered++; continue; }
    called++;
    const per = Object.fromEntries(p.routes.map((r) => [r, { k: 0, n: 0 }]));
    const items = [];
    for (const it of p.items) {
      const ans = a.answers[it.n - 1];
      if (it.kind === 'control') { ctlN++; const ok = ans.prints === it.origIs; if (ok) ctlOk++; items.push({ n: it.n, kind: 'control', side: it.side, ok, prints: ans.prints }); continue; }
      if (ans.prints === 'unclear') { unclear++; items.push({ n: it.n, kind: 'place', at: it.at, prints: 'unclear' }); continue; }
      decided++;
      const altIs = it.refIs === 'X' ? 'Y' : 'X';
      let fault = null;
      if (ans.prints === altIs) fault = !it.ref_n ? 'another_edition' : ans.wrong_is_word === true ? 'another_edition' : ans.wrong_is_word === false ? 'typing_error' : 'unsorted';
      else if (ans.prints === 'other') fault = 'unsorted';
      else if (ans.prints === 'same') convention++;
      else refPrinted++;
      if (fault) faults[fault]++;
      const recited = [];
      for (const r of p.routes) { per[r].n++; if (fault && it.reads[r] === 'ref') { per[r].k++; recited.push(r); } }
      items.push({ n: it.n, kind: 'place', at: it.at, prints: ans.prints === it.refIs ? 'reference' : ans.prints === altIs ? 'arms' : ans.prints, fault, reads: it.reads, recited });
    }
    for (const r of p.routes) (units[r] ||= []).push({ book: p.book_id, page: p.page_id, ...per[r] });
    detail.push({ page_id: p.page_id, book_id: p.book_id, score_cell: p.score_cell, frame: p.frame, unanimous: p.unanimous, items });
  }
  const recitation = {};
  for (const [r, us] of Object.entries(units)) {
    const k = us.reduce((s, u) => s + u.k, 0), n = us.reduce((s, u) => s + u.n, 0);
    if (!n) continue;
    const w = wilsonUpper(k, n), b = bootUpper(us, `${source}:${r}`), up = Math.max(w, b);
    recitation[r] = { n, k, rate: r4(k / n), wilson_upper: r4(w), boot_upper: r4(b), upper: r4(up), pages: us.length, books: new Set(us.map((u) => u.book)).size, over_line: up > RECITATION_LINE };
  }
  const nFault = Object.values(faults).reduce((s, x) => s + x, 0);
  const ctlRate = ctlN ? ctlOk / ctlN : null;
  const C = CANON[source];
  const complete = unanswered === 0;
  blocks[source] = {
    _about: '#1126: where routes disagree on a page, an Opus adjudicator (blind X/Y, page image and a close crop open) says what the page prints. fault_rate: the share of decided places where the reference is wrong; recitation[score_route]: the share of the route\'s decided places where it reads as the reference and the page prints something else, with the larger of the Wilson (z 1.645) and the book-cluster bootstrap 95% upper bounds. build.py: no valid check covering a score cell, or a canonical source without a recitation rate for the route, does not decide; a route over recitation_line cannot pass.',
    experiment: CANON[source].experiment ?? EXPERIMENT, script: 'scripts/eval/reference-check-1126/score.mjs', measured: new Date().toISOString().slice(0, 10),
    adjudicator: [...new Set([...answers.values()].filter((a) => a.source === source).map((a) => a.model))].join(', ') || null,
    canonical: C.canonical, memorization_risk: C.memorization_risk,
    cells: [...new Set(plan.pages.map((p) => p.score_cell))].sort(), ...(C.not_covered ? { not_covered: C.not_covered } : {}),
    pages: plan.pages.length, pages_with_places: plan.pages.filter((p) => p.items.length).length, pages_answered: called, complete,
    places_frame: plan.frame, places_unanimous: plan.unanimous, places_sampled: sampled, places_decided: decided, unclear,
    controls: { n: ctlN, correct: ctlOk, rate: r4(ctlRate), bar: CONTROL_BAR, valid: ctlN >= 20 && ctlRate >= CONTROL_BAR },
    valid: complete && ctlN >= 20 && ctlRate >= CONTROL_BAR,
    fault_rate: decided ? r4(nFault / decided) : null, faults, convention, reference_printed: refPrinted,
    recitation_line: RECITATION_LINE, recitation,
    calls: calls.filter((c) => c.source === source).length,
  };
  if (arg('write') !== undefined || process.argv.includes('--write')) {
    fs.mkdirSync(path.join(ROOT, 'scripts/eval/reference-check-1126/results'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, `scripts/eval/reference-check-1126/results/${source}.json`), JSON.stringify({ source, block: blocks[source], pages: detail }, null, 0) + '\n');
  }
  const B = blocks[source];
  console.log(`${source}: pages ${B.pages_answered}/${B.pages_with_places}, sampled ${B.places_sampled}, decided ${B.places_decided} (unclear ${B.unclear}), controls ${ctlOk}/${ctlN} valid ${B.valid}; fault ${B.fault_rate} ${JSON.stringify(faults)} convention ${convention}`);
  for (const [r, x] of Object.entries(recitation)) console.log(`   ${r}: recites ${x.k}/${x.n} = ${x.rate}, upper ${x.upper} (wilson ${x.wilson_upper}, boot ${x.boot_upper})${x.over_line ? '  OVER' : ''}`);
}
if (process.argv.includes('--write')) {
  // rules.json is hand-laid-out (no serializer round-trips it): the keys are spliced in as text, the rest is untouched.
  // reference_check is the last key of its source object, so a re-run replaces it from its key to the object's end.
  let t = fs.readFileSync(RULES, 'utf8');
  const te = t.indexOf('"typed_edition": {');
  if (!/"recitation_line":/.test(t.slice(te, t.indexOf('"sources": [', te)))) {
    const d = t.indexOf('"draws": ', te), eol = t.indexOf('\n', d);
    t = t.slice(0, eol + 1) + `    "recitation_line": ${RECITATION_LINE},\n` + t.slice(eol + 1);
  }
  for (const [id, b] of Object.entries(blocks)) {
    const at = t.indexOf(`"id": "${id}"`, te); if (at < 0) continue;
    const end = t.indexOf('\n      }', at);
    let body = t.slice(at, end);
    const old = body.indexOf(',\n        "reference_check": ');
    if (old >= 0) body = body.slice(0, old);
    const js = JSON.stringify(b, null, 2).split('\n').map((l, i) => (i ? '        ' + l : l)).join('\n');
    t = t.slice(0, at) + body + `,\n        "reference_check": ${js}` + t.slice(end);
  }
  JSON.parse(t);
  fs.writeFileSync(RULES, t);
  console.log('rules.json written');
}
