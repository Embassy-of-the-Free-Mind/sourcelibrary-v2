/**
 * v3 #1829, step 4 (no model calls). Over the 500 gate proposals (seed gate-1804):
 *   1. fidelity: proposeOld() must give back the gate's own candidate lists (same sns, same order);
 *      if it does not, every "old vs new" comparison downstream is against the wrong baseline.
 *   2. regression: for each row the gate accepted, does proposeNew() on the catalogue alone (no page
 *      facts, which would need a model call) still propose the accepted record? Share kept, and list sizes.
 *
 *   node --max-old-space-size=16000 --env-file=<env> scripts/eval/ustc-recall-1829/regress.mjs <gate-dir> <out.json>
 *
 * PRIOR ART: scripts/catalog-coverage/ustc-edition-link.mjs propose (the gate's lists come from it); no
 * regression harness for it exists (looked in scripts/eval/INDEX.md, scripts/catalog-coverage/, tests/unit/).
 */
import fs from 'node:fs';
import { loadUstc, proposeOld, proposeNew } from './lib.mjs';
import { accepted } from './pool-def.mjs';

const [, , GATE, OUT] = process.argv;
const rj = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const P = rj(`${GATE}/p500.jsonl`), J = new Map(rj(`${GATE}/jfinal.jsonl`).map((r) => [r.book_id, r]));
const t0 = Date.now(); const U = await loadUstc(); console.log(`index ${U.E.length} in ${((Date.now() - t0) / 1000) | 0}s`);
let same = 0; const diff = [];
let kept = 0, acc = 0; const lost = []; let nOld = 0, nNew = 0;
for (const p of P) {
  const o = proposeOld(U, p);
  const a = o.map((c) => c.sn).join(','), g = p.candidates.map((c) => c.sn).join(',');
  if (a === g) same++; else diff.push({ book_id: p.book_id, gate: g, ours: a });
  const n = proposeNew(U, p, null); nOld += p.candidates.length; nNew += n.length;
  const j = J.get(p.book_id);
  if (j && accepted(j)) { acc++; if (n.some((c) => c.sn === j.sn)) kept++; else lost.push({ book_id: p.book_id, sn: j.sn, title: p.title, author: p.author, year: p.year, new: n.map((c) => `${c.sn} ${c.score} ${c.author_1} | ${c.title.slice(0, 60)} | ${c.year}`) }); }
}
const res = { fidelity: { same, of: P.length, diff: diff.slice(0, 20) }, regression: { accepted: acc, kept, lost }, mean_candidates: { old: +(nOld / P.length).toFixed(2), new_catalogue_only: +(nNew / P.length).toFixed(2) } };
fs.writeFileSync(OUT, JSON.stringify(res, null, 1));
console.log(JSON.stringify({ fidelity: `${same}/${P.length}`, regression: `${kept}/${acc}`, lost: lost.length, mean: res.mean_candidates }));
