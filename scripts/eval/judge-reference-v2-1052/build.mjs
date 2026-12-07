// PRIOR ART: see lib.mjs. The truth functions are #7880's `cerLines` and #7263's `truthLatin` / `truthHan`, imported;
// #765's `pageRule` (which places B flagged) is imported unchanged.
/**
 * #1052 step 1: the correction rows (one per adjudicated place, both families), the status of each place, the patches,
 * the v2 texts and the per-page summary. Called from run.mjs (stages `corrections` and `v2`). No model call.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as L from './lib.mjs';
import { pageRule } from '../judge-blind-read-765/lib.mjs';
import { cerLines } from '../judge-calibration-7263/lib.mjs';
import { truthLatin, truthHan } from '../judge-cal-7866bar-7263/lib.mjs';

const M = L.M;
const safe = (id) => id.replace(/[^A-Za-z0-9._-]+/g, '_');
const r4 = (x) => (x == null ? null : +(+x).toFixed(4));
/** Sources whose licence allows their text in this public repo (rights.json of typed-refs-6012; Kanripo CC BY-SA 4.0). */
export const TEXT_OK = { 'eebo-tcp': 'CC0 1.0', camena: 'CC BY-SA', kanripo: 'CC BY-SA 4.0' };

/** Every adjudicated place of every page, with both answers, its position, and its status. */
export function corrections(ctx) {
  const { OUT, RESULTS, M623, B765, J, jsonl, Jgz, W, diffsAt, diffs765 } = ctx;
  const pages = J(path.join(OUT, 'pages.json')), T = Jgz(path.join(OUT, 'texts.json.gz'));
  const ans623 = {}; for (const w of ['opus', 'flash']) { ans623[w] = new Map(); for (const r of jsonl(path.join(M623, `answers-${w}.jsonl`))) if (r.answers) ans623[w].set(r.key, r.answers); }
  const ans1052 = {}; for (const w of ['opus', 'flash']) { ans1052[w] = new Map(); for (const r of jsonl(path.join(OUT, `answers-${w}.jsonl`))) if (r.answers) ans1052[w].set(r.cid, r.answers); }
  const pend = J(path.join(OUT, 'pending.json'));
  const looks = new Map(jsonl(path.join(B765, 'looks-s1.jsonl')).filter((r) => r.answers).map((r) => [r.id, r.answers]));
  const conf = new Map(jsonl(path.join(B765, 'confirm-flash.jsonl')).filter((r) => r.answers).map((r) => [r.id, r.answers]));
  const rows = [], controls = { opus: [], flash: [] }, notes = [];
  for (const p of pages) {
    const t = T[p.key];
    const words = p.study === 'typed' && TEXT_OK[p.source];
    const base = { key: p.key, pid: p.pid, study: p.study, stratum: p.stratum, source: p.source, script: p.script };
    if (p.in623) {
      const it = J(path.join(M623, 'items', `${p.key}.json`));
      const pos = diffsAt(p, t).diffs;
      const placeOf = new Map();   // diff index -> { from, aO, aF, d (asked copy) }
      it.asked_items.forEach((d, j) => { if (d.control) return; placeOf.set(d.i, { from: '623', d, aO: ans623.opus.get(p.key)?.[j] ?? null, aF: ans623.flash.get(p.key)?.[j] ?? null }); });
      for (const call of pend.filter((c) => c.key === p.key)) {
        const aO = ans1052.opus.get(call.cid), aF = ans1052.flash.get(call.cid);
        call.places.forEach((d, j) => {
          if (d.control) { for (const [w, a] of [['opus', aO], ['flash', aF]]) if (a) { const c = M.classOf(d, a[j], d.read_is); controls[w].push({ cid: call.cid, side: d.control.side, expect: d.control.expect, got: c, right: d.control.expect === 'G' ? c === 'G' : M.isR(c) }); } return; }
          placeOf.set(d.i, { from: '1052', d, aO: aO?.[j] ?? null, aF: aF?.[j] ?? null });
        });
      }
      for (const [i, x] of placeOf) {
        const d = { ...x.d, refText: x.d.ref_raw, otherText: x.d.read_raw };
        const refIs = d.read_is === 'X' ? 'Y' : 'X';
        const st = L.statusOf(d, x.aO, x.aF, refIs, p.script);
        const P = pos[i];
        const row = { ...base, from: x.from, i, orientation: 'read_vs_ref', side: P.side, at: P.at, line: P.line ?? null,
          ref_pos: p.script === 'han' ? null : P.ref_pos, ref_line_at: P.ref_line_at ?? null, w_pos: p.script === 'han' ? P.w_pos : null, ed: P.ed,
          prints_opus: x.aO?.prints ?? null, prints_flash: x.aF?.prints ?? null,
          cls_opus: x.aO ? M.classOf({ ...d, script: p.script }, x.aO, d.read_is) : null, cls_flash: x.aF ? M.classOf({ ...d, script: p.script }, x.aF, d.read_is) : null,
          status: st.status, why: st.why ?? null };
        if (st.status === 'corrected') { row.reading_raw = st.reading.raw; row.reading_fold = st.reading.fold; row.corrected_ed = L.levenshtein(L.foldFor(d.refText, p.script), st.reading.fold); }
        if (words) Object.assign(row, { ref_reading: d.refText, read_reading: d.otherText, printed_opus: x.aO?.printed ?? null, printed_flash: x.aF?.printed ?? null });
        rows.push(row);
      }
    }
    if (p.clean_id) {
      const c = J(path.join(B765, 'compare', 's1', `${p.clean_id}.json`));
      const a = looks.get(p.clean_id) || [];
      pageRule(c.diffs, a, c.ref_letters);
      const flagged = c.diffs.filter((d) => d.flag);
      const fa = conf.get(p.clean_id) || null;
      const D = diffs765(p);
      // the reference's own tokens: #765's candidate is the reference (typed print: with its notes appended)
      let nRefTok = null;
      if (p.script !== 'han') {
        const refTok = L.tokenLinesI(t.ref, p.script).flat(), candTok = D.read_tokens;
        nRefTok = refTok.length;
        for (let x = 0; x < refTok.length; x++) if (refTok[x].norm !== candTok[x]?.norm) throw new Error(`${p.key}: #765 candidate tokens are not the reference's at ${x}`);
      } else if (L.foldHan(L.bodyText(D.cleanText)) !== t.pbs[t.k].text) throw new Error(`${p.key}: #765 candidate is not leaf k`);
      const leafOff = p.script === 'han' && t.k > 0 ? [...t.pbs[t.k - 1].text].length : 0;
      flagged.forEach((d0, j) => {
        const d = { ...d0, refText: d0.read_raw, otherText: d0.ref_raw };
        const aO = a.find((x) => x.n === d0.n) ?? null, aF = fa ? (fa.find((x) => x.n === j + 1) ?? null) : null;
        const st = L.statusOf(d, aO, aF, d0.read_is, p.script);
        const P = D.diffs[d0.i];
        let refPos = null, wPos = null, inNotes = false;
        if (p.script === 'han') {
          // an omission here is blind-read text at the head or tail that the reference lacks: insert at its start or end
          const q = P.q_pos ?? (P.at === 0 ? [0, 0] : [[...D.Q].length, [...D.Q].length]);
          wPos = [q[0] + leafOff, q[1] + leafOff];
        }
        else { refPos = P.read_pos; if (refPos[0] >= nRefTok || refPos[1] > nRefTok) inNotes = true; }
        const row = { ...base, from: '765', i: d0.i, n: d0.n, orientation: 'ref_is_read', side: P.side, at: P.at, line: null,
          ref_pos: inNotes ? null : refPos, ref_line_at: null, w_pos: wPos, ed: P.ed, in_notes: inNotes || undefined,
          prints_opus: aO?.prints ?? null, prints_flash: aF?.prints ?? null,
          cls_opus: aO ? M.classOf({ ...d0, script: p.script }, aO, d0.read_is) : null, cls_flash: aF ? M.classOf({ ...d0, script: p.script }, aF, d0.read_is) : null,
          status: st.status, why: st.why ?? null };
        if (inNotes && st.status === 'corrected') { row.status = 'unsettled'; row.why = 'in the notes, not patched'; }
        if (row.status === 'corrected') { row.reading_raw = st.reading.raw; row.reading_fold = st.reading.fold; row.corrected_ed = L.levenshtein(L.foldFor(d.refText, p.script), st.reading.fold); }
        if (words) Object.assign(row, { ref_reading: d.refText, read_reading: d.otherText, printed_opus: aO?.printed ?? null, printed_flash: aF?.printed ?? null });
        rows.push(row);
      });
    }
  }
  // overlapping corrections on one reference: identical ones merge; different ones both become unsettled
  const byKey = new Map(); for (const r of rows.filter((x) => x.status === 'corrected')) { if (!byKey.has(r.key)) byKey.set(r.key, []); byKey.get(r.key).push(r); }
  let merged = 0, conflicts = 0;
  for (const rs of byKey.values()) {
    const span = (r) => r.ref_pos ?? r.w_pos;
    for (let a = 0; a < rs.length; a++) for (let b = a + 1; b < rs.length; b++) {
      const x = rs[a], y = rs[b], sx = span(x), sy = span(y);
      if (!sx || !sy) continue;
      const overlap = (sx[0] < sy[1] && sy[0] < sx[1]) || (sx[0] === sx[1] && sy[0] === sy[1] && sx[0] === sy[0]);
      if (!overlap) continue;
      if (x.dup_of || y.dup_of || x.status !== 'corrected' || y.status !== 'corrected') continue;
      if (sx[0] === sy[0] && sx[1] === sy[1] && x.reading_fold === y.reading_fold) { y.dup_of = `${x.from}:${x.i}`; merged++; continue; }
      // overlapping, not identical: compatible when the narrower place's reading is inside the wider one's (the wider
      // place covers it, and says the same there); the wider patch is kept
      const wx = sx[1] - sx[0], wy = sy[1] - sy[0];
      const [wide, narrow] = wx >= wy ? [x, y] : [y, x];
      if (narrow.reading_fold === '' ? wide.reading_fold === '' : wide.reading_fold.includes(narrow.reading_fold)) {
        narrow.dup_of = `${wide.from}:${wide.i}`; narrow.covered = true; merged++; continue;
      }
      for (const r of [x, y]) if (r.status === 'corrected') { r.status = 'unsettled'; r.why = 'conflict: overlaps another correction'; delete r.reading_raw; delete r.reading_fold; delete r.corrected_ed; }
      conflicts++;
    }
  }
  W(path.join(OUT, 'corrections.json'), rows);
  // committed rows: no CHURRO words (none were added for CHURRO; reading_raw / reading_fold are words too)
  const pub = rows.map((r) => (r.study === 'churro' || !TEXT_OK[r.source] ? (({ reading_raw, reading_fold, ...k }) => k)(r) : r));
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'corrections.jsonl'), pub.map((r) => JSON.stringify(r)).join('\n') + '\n');
  W(path.join(OUT, 'controls.json'), controls);
  const tally = {}; for (const r of rows) { const k = `${r.from}:${r.status}`; tally[k] = (tally[k] ?? 0) + 1; }
  const ctl = Object.fromEntries(Object.entries(controls).map(([w, c]) => [w, `${c.filter((x) => x.right).length}/${c.length}`]));
  console.log(`${rows.length} places; ${JSON.stringify(tally)}; merged ${merged}, conflicts ${conflicts}; controls ${JSON.stringify(ctl)}`);
  return { rows, controls };
}

/** v2 texts and the per-page summary. */
export function v2(ctx) {
  const { OUT, RESULTS, M623, REPO, J, jsonl, Jgz, Wgz, W, diffsAt } = ctx;
  const pages = J(path.join(OUT, 'pages.json')), T = Jgz(path.join(OUT, 'texts.json.gz'));
  const rows = J(path.join(OUT, 'corrections.json'));
  const pend = J(path.join(OUT, 'pending.json'));
  const answered = {}; for (const w of ['opus', 'flash']) answered[w] = new Set(jsonl(path.join(OUT, `answers-${w}.jsonl`)).filter((r) => r.answers).map((r) => r.cid));
  const cer7263 = new Map(jsonl(path.join(REPO, 'scripts/eval/judge-calibration-7263/results/rows.jsonl')).filter((r) => r.kind === 'read' && !r.repeat_of).map((r) => [`ch-${r.id}`, r.cer_lines]));
  const truth7263 = new Map(jsonl(path.join(REPO, 'scripts/eval/judge-cal-7866bar-7263/results/truth.jsonl')).map((t) => [`ty-${t.uid}`, t]));
  const out = {}, summary = [], baseCheck = { same: 0, differ: [] };
  for (const p of pages) {
    const t = T[p.key];
    const mine = rows.filter((r) => r.key === p.key);
    const patches = mine.filter((r) => r.status === 'corrected' && !r.dup_of);
    let v2t, baseT, letters, mode = null;
    if (p.script === 'han') {
      const k0 = Math.max(0, t.k - 1), leaves = t.pbs.slice(k0, t.k + 2).map((x) => x.text);
      const pl = L.patchHan(leaves, patches.map((r) => ({ w_pos: r.w_pos, fold: r.reading_fold })));
      v2t = { leaves: pl, k0, k: t.k }; baseT = { leaves, k0, k: t.k };
      letters = [...t.pbs[t.k].text].length;
    } else {
      const pr = L.patchLatinRaw(t.ref, p.script, patches.map((r) => ({ ref_pos: r.ref_pos, ref_line_at: r.ref_line_at, raw: r.reading_raw })));
      v2t = pr.text; mode = pr.mode;
      baseT = pr.mode === 'raw' ? t.ref : L.serialiseLatin(t.ref, p.script);
      letters = L.tokenLinesI(t.ref, p.script).flat().reduce((a, x) => a + x.norm.length, 0);
    }
    out[p.key] = { v2: v2t, base: baseT };
    // the unpatched write-back must give the published truth
    let b, pub;
    if (p.study === 'churro') { b = cerLines(baseT, t.read, p.script); pub = cer7263.get(p.key); }
    else if (p.script === 'han') { const pbs = t.pbs.map((x, i) => (i >= baseT.k0 && i < baseT.k0 + baseT.leaves.length ? { ...x, text: baseT.leaves[i - baseT.k0] } : x)); const tr = truthHan(t.read, pbs, t.k); b = tr.cer; pub = truth7263.get(p.key).cer; }
    else { const tr = truthLatin(t.read_raw, { text: baseT, notes: t.notes }, [t.win[0], baseT, t.win[2]]); const tp = truth7263.get(p.key); b = Math.max(tr.miss, tr.extra); pub = Math.max(tp.miss, tp.extra); }
    if (Math.abs(b - pub) <= 0.0005) baseCheck.same++; else baseCheck.differ.push({ key: p.key, base: r4(b), published: r4(pub) });
    // per page summary
    const it = p.in623 ? J(path.join(M623, 'items', `${p.key}.json`)) : null;
    const nD = it ? it.diffs.length : null;
    const from623 = mine.filter((r) => r.from !== '765');
    const askedBoth = from623.filter((r) => r.prints_opus && r.prints_flash).length;
    const calls = pend.filter((c) => c.key === p.key);
    const full = it ? askedBoth === nD : null;
    const cnt = (f, s) => mine.filter((r) => (f == null || (f === '765' ? r.from === '765' : r.from !== '765')) && r.status === s).length;
    const corrEd = patches.reduce((a, r) => a + (r.corrected_ed || 0), 0);
    summary.push({ key: p.key, study: p.study, stratum: p.stratum, source: p.source, in623: p.in623, in765: !!p.clean_id, patch_mode: mode,
      n_diffs: nD, asked_both: it ? askedBoth : null, calls_1052: calls.length, calls_1052_answered: { opus: calls.filter((c) => answered.opus.has(c.cid)).length, flash: calls.filter((c) => answered.flash.has(c.cid)).length },
      full, places_765: mine.filter((r) => r.from === '765').length,
      corrected: patches.length, corrected_623: cnt('623', 'corrected'), corrected_765: cnt('765', 'corrected'), unsettled: cnt(null, 'unsettled'), convention: cnt(null, 'convention'), stands: cnt(null, 'stands'),
      ref_letters: letters, corrected_letter_edits: corrEd, ref_error_rate: r4(corrEd / Math.max(1, letters)) });
  }
  Wgz(path.join(OUT, 'v2-texts.json.gz'), out);
  fs.writeFileSync(path.join(RESULTS, 'pages.jsonl'), summary.map((r) => JSON.stringify(r)).join('\n') + '\n');
  // the v2 texts the licence allows in the repo: typed print (EEBO-TCP, CAMENA) and Kanripo, pages with a correction
  const repoTexts = {};
  for (const p of pages) {
    const s = summary.find((x) => x.key === p.key);
    if (p.study !== 'typed' || !TEXT_OK[p.source] || !s.corrected) continue;
    const v = out[p.key].v2;
    repoTexts[p.key] = { source: p.source, licence: TEXT_OK[p.source], book_id: p.book_id, page_id: p.page_id, ...(p.script === 'han' ? { leaves: v.leaves, first_leaf: v.k0, leaf: v.k } : { text: v }) };
  }
  W(path.join(RESULTS, 'v2-texts.json'), repoTexts);
  console.log(`base write-back equals the published truth on ${baseCheck.same}/${pages.length}; differs: ${JSON.stringify(baseCheck.differ.slice(0, 10))}`);
  W(path.join(OUT, 'base-check.json'), baseCheck);
  const tot = (f) => summary.filter(f).length;
  console.log(`pages with a correction ${tot((s) => s.corrected)}; full ${tot((s) => s.full === true)}, partial ${tot((s) => s.full === false)}; repo texts ${Object.keys(repoTexts).length}`);
}
