#!/usr/bin/env node
// PRIOR ART: scripts/lib/quality-sample.mjs repeatAgreement() (v3#811 item 7) — book-level `fix` agreement for the
// paired-fifths repeat stratum only; scripts/eval/lib/agreement-stats.mjs binaryAgreement/weightedKappa — the maths,
// reused here. This is the page-level repeat agreement over every source in eval_judgments (#2151 part 3).
//
// Test-retest from the evaluation store (#2151): the same text on the same page judged twice by the same instrument.
// A pair is two eval_judgments page rows with the same page_id, task and text_hash and the same instrument, one the
// first judgment (rep 0; from the repeat's own round when it has one) and one a repeat: `rep > 0` (route-judge #retest rows, the job eval-store re-judge), or a
// paired-fifths `…-repeat` run against its `…-uniform` run. A pair whose two texts differ is not a repeat and is skipped.
//
// Per round: pairs, observed agreement and Cohen's κ on `serious` and `accept`, Gwet's AC1 (κ is unstable when
// almost every verdict is the same), and quadratic-weighted κ on fidelity 1–5 where both sides have it.
//
//   node --env-file=.env.production.local scripts/eval/store/repeat-agreement.mjs [--test=<substring>] [--json <file>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { binaryAgreement, weightedKappa } from '../lib/agreement-stats.mjs';

export const STORE_COLLECTION = 'eval_judgments';

/** The round a row belongs to, with a paired-fifths repeat run folded onto its uniform run. */
export const roundOf = (r) => String(r.test_id ?? r.run_id ?? '').replace(/-repeat$/, '-uniform');
/** Whether a row is the repeat side of a pair. */
export const isRepeat = (r) => (r.rep ?? 0) > 0 || /-repeat$/.test(String(r.test_id ?? ''));

/**
 * Pairs [first, repeat] from page rows, one per (round of the repeat, page, task, text). The first judgment is taken
 * from the repeat's own round when it has one, else from any round judged by the same instrument (a route-judge
 * #retest can re-judge a text first judged under a sibling test id: 56 of zh-reocr-cheap-arms-7263's 60 were).
 */
export function repeatPairs(rows) {
  const firsts = new Map(); // page|task|text|instrument -> rows (rep 0)
  const repeats = new Map(); // round|page|task|text -> earliest repeat
  const ok = (r) => r.page_id && r.text_hash && r.verdict;
  const earlier = (x, y) => !y || String(x.judged_at ?? '') < String(y.judged_at ?? '');
  for (const r of rows) {
    if (!ok(r)) continue;
    if (isRepeat(r)) { const k = [roundOf(r), r.page_id, r.task, r.text_hash].join('|'); if (earlier(r, repeats.get(k))) repeats.set(k, r); }
    else { const k = [r.page_id, r.task, r.text_hash, r.judge?.instrument ?? ''].join('|'); firsts.set(k, [...(firsts.get(k) ?? []), r]); }
  }
  const pairs = [];
  for (const rep of repeats.values()) {
    const cands = firsts.get([rep.page_id, rep.task, rep.text_hash, rep.judge?.instrument ?? ''].join('|')) ?? [];
    const same = cands.filter((f) => roundOf(f) === roundOf(rep));
    const pick = (same.length ? same : cands).reduce((best, f) => (earlier(f, best) ? f : best), null);
    if (pick) pairs.push([pick, rep]);
  }
  return pairs;
}

const r3 = (x) => (x == null || Number.isNaN(x) ? null : Math.round(x * 1000) / 1000);

/** Agreement figures for a list of pairs. */
export function agreement(pairs) {
  const out = { pairs: pairs.length };
  for (const f of ['serious', 'accept']) {
    const p = pairs.filter(([a, b]) => typeof a.verdict[f] === 'boolean' && typeof b.verdict[f] === 'boolean').map(([a, b]) => [a.verdict[f], b.verdict[f]]);
    if (!p.length) { out[f] = null; continue; }
    const s = binaryAgreement(p);
    out[f] = { n: s.n, agree: r3(s.observed), kappa: Number.isFinite(s.kappa) ? r3(s.kappa) : null, ac1: r3(s.ac1), rate_first: r3(s.positive_a), rate_repeat: r3(s.positive_b) };
  }
  const fid = pairs.map(([a, b]) => [a.verdict.fidelity, b.verdict.fidelity]).filter(([a, b]) => Number.isInteger(a) && Number.isInteger(b) && a >= 1 && a <= 5 && b >= 1 && b <= 5);
  out.fidelity = fid.length ? { n: fid.length, exact: r3(fid.filter(([a, b]) => a === b).length / fid.length), kappa_w: r3(weightedKappa(fid, 5)) } : null;
  return out;
}

/** Per-round and overall agreement over the store's repeat pairs. */
export function summarise(rows) {
  const pairs = repeatPairs(rows);
  const byRound = new Map();
  for (const p of pairs) { const k = roundOf(p[1]); byRound.set(k, [...(byRound.get(k) ?? []), p]); }
  const rounds = [...byRound].map(([round, ps]) => ({ round, judge: ps[0][1].judge?.model ?? null, instrument: ps[0][1].judge?.instrument ?? null, ...agreement(ps) }))
    .sort((a, b) => b.pairs - a.pairs);
  return { pairs: pairs.length, overall: agreement(pairs), rounds };
}

async function main() {
  const args = process.argv.slice(2);
  const test = args.find((a) => a.startsWith('--test='))?.slice(7);
  const jsonAt = args.indexOf('--json');
  const { MongoClient } = await import('mongodb');
  const client = await MongoClient.connect(process.env.MONGODB_URI);
  try {
    const E = client.db('bookstore').collection(STORE_COLLECTION);
    // Only the rounds that hold a repeat are read: first find them, then read their page rows.
    const repeatRounds = new Set();
    for await (const r of E.find({ grain: 'page', $or: [{ rep: { $gt: 0 } }, { test_id: /-repeat$/ }] }, { projection: { test_id: 1, run_id: 1 } }).batchSize(1000)) repeatRounds.add(roundOf(r));
    const ids = [...repeatRounds].filter((t) => !test || t.includes(test));
    const want = [...new Set(ids.flatMap((t) => [t, t.replace(/-uniform$/, '-repeat')]))];
    const proj = { projection: { test_id: 1, run_id: 1, rep: 1, page_id: 1, task: 1, text_hash: 1, verdict: 1, judge: 1, judged_at: 1 } };
    const rows = await E.find({ grain: 'page', test_id: { $in: want } }, proj).batchSize(1000).toArray();
    // First judgments of the repeated texts made under another test id (see repeatPairs).
    const repPages = [...new Set(rows.filter(isRepeat).map((r) => r.page_id).filter(Boolean))];
    const seen = new Set(rows.map((r) => String(r._id)));
    for (let i = 0; i < repPages.length; i += 500) {
      for await (const r of E.find({ grain: 'page', page_id: { $in: repPages.slice(i, i + 500) }, rep: { $in: [0, null] }, test_id: { $nin: want } }, proj).batchSize(1000)) if (!seen.has(String(r._id))) rows.push(r);
    }
    const s = summarise(rows);
    const line = (name, a) => `${name.padEnd(58)} pairs ${String(a.pairs).padStart(4)}  serious agree ${a.serious?.agree ?? '-'} κ ${a.serious?.kappa ?? '-'} AC1 ${a.serious?.ac1 ?? '-'}  accept agree ${a.accept?.agree ?? '-'} κ ${a.accept?.kappa ?? '-'}${a.fidelity ? `  fidelity exact ${a.fidelity.exact} κw ${a.fidelity.kappa_w}` : ''}`;
    console.log(`REPEAT AGREEMENT (eval_judgments: same page, task and text, judged twice)`);
    for (const r of s.rounds) console.log(line(r.round, r));
    console.log(line('ALL', { pairs: s.pairs, ...s.overall }));
    if (jsonAt >= 0) fs.writeFileSync(args[jsonAt + 1], JSON.stringify({ at: new Date().toISOString(), ...s }, null, 1));
  } finally { await client.close(); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main().catch((e) => { console.error(e); process.exit(1); });
