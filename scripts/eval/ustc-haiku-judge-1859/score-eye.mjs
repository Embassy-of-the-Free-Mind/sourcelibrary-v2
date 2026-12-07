#!/usr/bin/env node
/**
 * v3 #1859: score the blind by-eye read against each arm's edition-scope number.
 *
 *   node score-eye.mjs --read <read dir with manifest.json and a*.jsonl> --scope <scope.json> --gate <gate dir> [--out <rows.json>]
 *
 * A number is NOT WRONG by eye when the reader names it (same_edition) or lists it among records that fit equally
 * (several_fit); WRONG when the reader names another record or none_fit; NO RESULT on cannot_see. Rows reused from
 * the #1804 gate's own read (`byeye-final.json`) are scored the same way from that read. Wilson 95% intervals.
 *
 * PRIOR ART: byeye-final.mjs (#1804 gate scorer, R2 haiku-gate tgz) — scores one arm against its own read; this
 * scores two arms on one read, plus the reused rows.
 */
import fs from 'node:fs';

const argv = process.argv.slice(2);
const arg = (k) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : null; };
const READ = arg('read');
const man = JSON.parse(fs.readFileSync(`${READ}/manifest.json`, 'utf8'));
const ans = new Map();
for (const f of fs.readdirSync(READ).filter((f) => /^a\d+\.jsonl$/.test(f))) for (const l of fs.readFileSync(`${READ}/${f}`, 'utf8').split('\n').filter(Boolean)) { const a = JSON.parse(l); ans.set(a.cid, a); }
const scope = new Map(JSON.parse(fs.readFileSync(arg('scope'), 'utf8')).map((x) => [x.book_id, x]));

export function wilson(k, n, z = 1.96) {
  if (!n) return [0, 0];
  const p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [Math.max(0, (c - m) / d), Math.min(1, (c + m) / d)];
}
const judgeOf = (sn, a) => {
  if (!sn) return null;
  if (!a) return 'no answer';
  if (a.verdict === 'cannot_see') return 'no result';
  if (a.verdict === 'same_edition') return String(a.pick) === String(sn) ? 'right' : 'wrong';
  if (a.verdict === 'several_fit') return (a.fits ?? []).map(String).includes(String(sn)) ? 'several-fit' : 'wrong';
  return 'wrong';
};
// Prior reads: same_edition on a shown record = that record named; several fit = fits.
const priorAns = (p) => ({ verdict: p.eye === 'same_edition' ? (p.eye_unique ? 'same_edition' : 'several_fit') : p.eye, pick: p.eye_sn, fits: p.fits ?? [p.eye_sn], source: `gate ${p.cid}` });

const rows = [];
for (const c of man.cases) {
  const a = ans.get(c.cid); const s = scope.get(c.book_id);
  if (c.set === 'decoy') { rows.push({ cid: c.cid, set: c.set, book_id: c.book_id, records_from: c.records_from, eye: a?.verdict ?? 'no answer', control_ok: a?.verdict === 'none_fit' || a?.verdict === 'cannot_see', leaf: a?.imprint_leaf ?? null, opened: a?.leaves_opened ?? [] }); continue; }
  rows.push({ cid: c.cid, set: c.set, book_id: c.book_id, haiku: s.haiku.shown, stored: s.stored.shown, sonnet2: s.sonnet2?.shown ?? null, eye: a?.verdict, eye_pick: a?.pick ?? null, eye_fits: a?.fits ?? [],
    h_eye: judgeOf(s.haiku.shown, a), s_eye: judgeOf(s.stored.shown, a), leaf: a?.imprint_leaf ?? null, opened: a?.leaves_opened ?? [], note: a?.note ?? null, source: 'this read' });
}
for (const r of man.reuse) {
  const s = scope.get(r.book_id); const p = r.prior[r.prior.length - 1]; const a = priorAns(p);
  rows.push({ cid: p.cid, set: r.set, book_id: r.book_id, haiku: s.haiku.shown, stored: s.stored.shown, sonnet2: s.sonnet2?.shown ?? null, eye: a.verdict, eye_pick: a.pick, eye_fits: a.fits,
    h_eye: judgeOf(s.haiku.shown, a), s_eye: judgeOf(s.stored.shown, a), leaf: null, opened: [], note: null, source: a.source });
}
const ed = rows.filter((r) => r.haiku && r.set !== 'known' && r.set !== 'decoy');
const notWrong = ed.filter((r) => r.h_eye === 'right' || r.h_eye === 'several-fit').length;
const decided = ed.filter((r) => r.h_eye !== 'no result' && r.h_eye !== 'no answer').length;
const [lo, hi] = wilson(notWrong, decided);
console.log(`Haiku edition rows by eye: not wrong ${notWrong}/${decided} [${(lo * 100).toFixed(1)}, ${(hi * 100).toFixed(1)}] · named alone ${ed.filter((r) => r.h_eye === 'right').length} · several-fit ${ed.filter((r) => r.h_eye === 'several-fit').length} · wrong ${ed.filter((r) => r.h_eye === 'wrong').length} · no result ${ed.length - decided} · bar 38/40 → ${notWrong >= 38 && decided >= 40 ? 'PASS' : notWrong >= 38 ? 'PASS on ' + decided : 'FAIL'}`);
for (const set of ['disagree', 'agree']) {
  const xs = ed.filter((r) => r.set === set); console.log(`  ${set}: ${xs.length} · ${JSON.stringify(xs.reduce((m, r) => ({ ...m, [r.h_eye]: (m[r.h_eye] || 0) + 1 }), {}))}`);
}
const dis = rows.filter((r) => r.set === 'disagree');
console.log(`disagreement rows ${dis.length}: Haiku-only ${dis.filter((r) => r.haiku && !r.stored).length} (eye: ${JSON.stringify(dis.filter((r) => r.haiku && !r.stored).reduce((m, r) => ({ ...m, [r.h_eye]: (m[r.h_eye] || 0) + 1 }), {}))}) · Sonnet-only ${dis.filter((r) => !r.haiku && r.stored).length} (eye on Sonnet's number: ${JSON.stringify(dis.filter((r) => !r.haiku && r.stored).reduce((m, r) => ({ ...m, [r.s_eye]: (m[r.s_eye] || 0) + 1 }), {}))})`);
const known = rows.filter((r) => r.set === 'known'), decoy = rows.filter((r) => r.set === 'decoy');
console.log(`controls: known ${known.filter((r) => r.h_eye === 'right').length}/${known.length} · decoys rejected ${decoy.filter((r) => r.control_ok).length}/${decoy.length}`);
for (const r of rows.filter((r) => ['wrong', 'no result', 'no answer'].includes(r.h_eye) || ['wrong', 'no result'].includes(r.s_eye) || (r.set === 'decoy' && !r.control_ok))) console.log('  look:', JSON.stringify(r));
if (arg('out')) fs.writeFileSync(arg('out'), JSON.stringify(rows, null, 1));
