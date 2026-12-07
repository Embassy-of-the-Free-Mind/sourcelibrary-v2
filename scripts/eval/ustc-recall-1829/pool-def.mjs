/**
 * v3 #1829: which gate books are "withheld", and why. Pure functions over the gate files.
 *
 *   accepted(j)  the gate's own acceptance, as `apply` reads it: same_edition, the sn among the
 *                proposed candidates, its USTC year within one of our stored year.
 *   twin(j)      an "unsure" whose candidates include two records with the same year, place and
 *                printer and overlapping titles: one edition catalogued twice (PR #1816 `twinOf`),
 *                which no candidate search can fix. Out of the pool.
 *   stratum(p,j) no_candidate | other_edition | different_work | unsure | same_edition_unaccepted |
 *                unparsed (a failed judge call: it needs a re-run, not a better search; reported apart) |
 *                twin | accepted.
 *
 * PRIOR ART: scripts/catalog-coverage/ustc-edition-link.mjs apply (the acceptance rule copied here);
 * PR #1816 twinOf (not on main; this is a looser count of the same case, for pool membership only).
 */
import { toks, fold } from './lib.mjs';

export function accepted(j) {
  if (j?.verdict !== 'same_edition') return false;
  const c = (j.candidates || []).find((x) => x.sn === j.sn);
  return !!c && !(j.year && Math.abs(c.year - j.year) > 1);
}
export function twin(j) {
  const C = j?.candidates || [];
  for (let a = 0; a < C.length; a++) for (let b = a + 1; b < C.length; b++) {
    const x = C[a], y = C[b];
    if (x.year !== y.year || fold(x.place).trim() !== fold(y.place).trim() || fold(x.printer_1).trim() !== fold(y.printer_1).trim()) continue;
    const tx = new Set(toks(x.title)), ty = toks(y.title); const inter = ty.filter((w) => tx.has(w)).length;
    if (inter / Math.max(1, Math.min(tx.size, ty.length)) >= 0.5) return true;
  }
  return false;
}
export function stratum(p, j) {
  if (!p.candidates?.length) return 'no_candidate';
  if (!j) return 'not_judged';
  if (accepted(j)) return 'accepted';
  if (j.verdict === 'unparsed') return 'unparsed';
  if (j.verdict === 'unsure') return twin(j) ? 'twin' : 'unsure';
  if (j.verdict === 'same_edition') return 'same_edition_unaccepted';
  return j.verdict; // other_edition | different_work
}
export const POOL = new Set(['no_candidate', 'other_edition', 'different_work', 'unsure', 'same_edition_unaccepted']);
