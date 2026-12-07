/**
 * v3 #1829, step 2: SEARCH with the page's words. For each pool book: the old candidate list
 * (proposeOld, = the gate's), the new one (proposeNew with the page facts), and for every new candidate
 *   need   the additions it needs (switch each off; the ones whose absence drop it from the top five)
 *   enough the additions that are each enough alone (all the others off)
 *   decoy  another edition of the same work by the catalogue (same work_cluster_id, or same surname
 *          stem with shared title words; a different year by 2+, or the same year with another place
 *          and printer), closest in year: shown to the judge in its place, to see the judge refuse it.
 *
 *   node --max-old-space-size=20000 --env-file=<env> search.mjs <work-dir>   → <work-dir>/search.jsonl
 *
 * PRIOR ART: scripts/catalog-coverage/ustc-edition-link.mjs propose (the old list); lib.mjs here.
 */
import fs from 'node:fs';
import { loadUstc, proposeOld, proposeNew, necessary, sufficient, toks, fold, ALL_ON } from './lib.mjs';

const [, , WORK] = process.argv;
const rj = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const pool = rj(`${WORK}/pool.jsonl`), F = new Map(rj(`${WORK}/facts.jsonl`).map((r) => [r.uid, r]));
const U = await loadUstc();
const byCluster = new Map();
U.E.forEach((e, i) => { if (e.work_cluster_id) { const a = byCluster.get(e.work_cluster_id); if (a) a.push(i); else byCluster.set(e.work_cluster_id, [i]); } });
const strip = ({ _t, _s, _st, _y, ...e }) => e;
function decoyFor(c) {
  const e = U.E[U.bySn.get(c.sn)];
  const other = (d) => d.sn !== e.sn && (Math.abs(d.year - e.year) >= 2 || (fold(d.place).trim() !== fold(e.place).trim() && fold(d.printer_1).trim() !== fold(e.printer_1).trim()));
  let pool = (byCluster.get(e.work_cluster_id) || []).map((i) => U.E[i]).filter(other);
  if (!pool.length) {
    const tw = new Set(e._t);
    pool = [];
    for (const [y, Y] of U.neu) { if (Math.abs(y - e.year) > 15) continue; for (const s of e._st) for (const i of Y.stem.get(s) || []) { const d = U.E[i]; if (other(d) && d._t.filter((w) => tw.has(w)).length >= Math.min(2, tw.size)) pool.push(d); } }
  }
  pool.sort((a, b) => Math.abs(a.year - e.year) - Math.abs(b.year - e.year) || a.sn - b.sn);
  return pool[0] ? strip(pool[0]) : null;
}
// With every addition off, the new search must be the old one: otherwise "enough alone" is measured from the wrong base.
const OFF = Object.fromEntries(Object.keys(ALL_ON).map((k) => [k, false]));
let base = 0; for (const r of pool) { const b = { title: r.title, original_title: r.original_title, author: r.author, year: r.year };
  if (proposeNew(U, b, null, OFF).map((c) => c.sn).join() === proposeOld(U, b).map((c) => c.sn).join()) base++; }
console.log(`all-off = old on ${base}/${pool.length}`);
const out = [];
for (const r of pool) {
  const f = F.get(r.uid)?.facts ?? null;
  const b = { title: r.title, original_title: r.original_title, author: r.author, year: r.year };
  const old = proposeOld(U, b), neu = proposeNew(U, b, f);
  const oldSn = new Set(old.map((c) => c.sn));
  const cands = neu.map((c) => ({ ...c, in_old: oldSn.has(c.sn), need: oldSn.has(c.sn) ? [] : necessary(U, b, f, c.sn), enough: oldSn.has(c.sn) ? [] : sufficient(U, b, f, c.sn), decoy: decoyFor(c) }));
  out.push({ uid: r.uid, book_id: r.book_id, stratum: r.stratum, control: r.control, old: old.map((c) => c.sn), candidates: cands,
    catalogue_title_words: toks([r.original_title, r.title].filter(Boolean).join(' ')).filter((w) => U.idf(w) > 4).length });
  const ctl = r.control ? ` control ${r.control} ${cands.some((c) => c.sn === r.control) ? 'FOUND' : 'MISSING'}` : '';
  console.log(r.uid, r.stratum, `old ${old.length} new ${neu.length} (${cands.filter((c) => !c.in_old).length} not in old)${ctl}`);
}
fs.writeFileSync(`${WORK}/search.jsonl`, out.map((r) => JSON.stringify(r)).join('\n') + '\n');
console.log(JSON.stringify({ books: out.length, with_new: out.filter((r) => r.candidates.length).length, with_old: out.filter((r) => r.old.length).length,
  mean_new: +(out.reduce((a, r) => a + r.candidates.length, 0) / out.length).toFixed(2),
  controls: out.filter((r) => r.control).map((r) => `${r.book_id.slice(0, 8)}:${r.candidates.some((c) => c.sn === r.control) ? 'found' : 'MISSING'}`) }));
