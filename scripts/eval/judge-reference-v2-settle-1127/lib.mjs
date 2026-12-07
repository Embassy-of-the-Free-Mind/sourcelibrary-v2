// PRIOR ART: scripts/eval/judge-reference-v2-1052/ (#1052: the places, both families' answers, `statusOf`, `readingOf`,
// `foldFor`, the patching, build.mjs `v2` and score.mjs `score`) — imported UNCHANGED; only the mapping from a
// correction row back to its asked place and its two answers is restated here, because build.mjs keeps it inside
// `corrections` (a check asserts the restatement gives #1052's status on all 3,398 rows).
// scripts/eval/judge-misses-by-kind-623/ (#623: `adjudicationPrompt`, `parseAdjudication`, `plantLatin`; gallery.mjs's
// full-width crop at the adjudicator's `y`) — imported, the crop restated with the margins declared in the record.
// Searched scripts/eval/INDEX.md ("settle", "third reading", "arbiter", "crop"): nothing re-asks disputed places.
/**
 * #1127: a third reading, on a close crop, of the 912 places #1052 left unsettled; v2.1 of the reference set.
 */
import { createHash } from 'node:crypto';
import * as R from '../judge-reference-v2-1052/lib.mjs';

export const SEED = 1127;
export const PER_CALL = 15;
export const N_CONTROLS = 20;
export const CONTROL_BAR = 0.9;
export const CAP = 120;
export const WEEKLY_MAX = 90;
export const h = (s) => createHash('sha256').update(String(s)).digest('hex');
export const seedOf = (s) => parseInt(h(`${SEED}:${s}`).slice(0, 8), 16);
export { R };

const clean = (s) => (/^\s*\(nothing\)\s*$/i.test(String(s ?? '')) ? '' : String(s ?? ''));

/**
 * The two disputed readings of an unsettled place: the distinct readings the two families named, in the order Opus,
 * Flash ("same" names the reference's reading), filled from the reference's reading and the other side's reading when
 * fewer than two are named (an "unclear", an unanswered call, an "other" with no letters). Each carries who named it.
 */
export function disputed(d, aO, aF, refIs, script) {
  const out = [];
  const push = (raw, who) => {
    const f = R.foldFor(raw, script);
    const hit = out.find((x) => x.fold === f);
    if (hit) { if (!hit.who.includes(who)) hit.who.push(who); return; }
    if (out.length < 2) out.push({ raw: clean(raw), fold: f, who: [who] });
  };
  for (const [who, a] of [['opus', aO], ['flash', aF]]) {
    if (!a) continue;
    if (a.prints === 'same') { push(d.refText, who); continue; }
    const r = R.readingOf(a, d, refIs, script);
    if (r) push(r.raw, who);
  }
  push(d.refText, 'ref');
  push(d.otherText, 'other_side');
  // tag the reference's own reading
  const refFold = R.foldFor(d.refText, script);
  for (const x of out) x.is_ref = x.fold === refFold;
  return out;
}

/** The answer of the crop reader: which of the two readings it names (or null), from X / Y and the seeded labels. */
export function cropReading(a, pl) {
  if (!a || (a.prints !== 'X' && a.prints !== 'Y')) return null;
  return a.prints === 'X' ? pl.cands[pl.x_is] : pl.cands[1 - pl.x_is];
}
