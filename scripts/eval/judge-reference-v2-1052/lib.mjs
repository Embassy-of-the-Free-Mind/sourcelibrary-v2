// PRIOR ART: scripts/eval/judge-misses-by-kind-623/lib.mjs (#623: `latinDiffs`, `hanDiffs`, `tokenLines`, `sampleDiffs`,
// `estimateEd`, `adjudicationPrompt`, `parseAdjudication`, `classOf`, `plantLatin`, `TAU`) — imported UNCHANGED; its
// alignment is restated here only to keep each difference's POSITION in the reference (it returns the words, not where
// they sit), and `checkSame` asserts on every page that the restatement gives exactly #623's differences.
// scripts/eval/judge-blind-read-765/lib.mjs (#765: `pageText`, the blind read in the reference's place) — imported.
// scripts/eval/judge-ladder-670/lib.mjs (#670: `kn`, `clusterCI`, `pairedClusterDiff`) — imported for the statistics.
// scripts/eval/judge-ladder-670/lib.mjs `confirmed` decides whether two adjudicators agree that a REFERENCE word is
// right (for planting); it does not name a shared printed reading, so the status rule below is new.
// Searched scripts/eval/INDEX.md (lib table: "reference", "correct", "patch", "v2"): nothing patches a reference text.
/**
 * #1052: a corrected reference set (v2) from the two-family adjudications of #623 and #765, and the re-scoring of
 * both judges on it. Pure helpers: position-aware differences, the reading each adjudicator says the page prints, the
 * status of a place, patching a reference, and the v2 truth.
 */
import { createHash } from 'node:crypto';
import { normalizeForScript, levenshtein, stripWrappers } from '../lib/metrics.mjs';
import * as M from '../judge-misses-by-kind-623/lib.mjs';
import { pageText } from '../judge-blind-read-765/lib.mjs';
import { bodyText, foldHan, bodyCer } from '../ground-truth-5935/lib.mjs';
import { kn, clusterCI, pairedClusterDiff } from '../judge-ladder-670/lib.mjs';

export const SEED = 1052;
export const TAU = M.TAU;
export const PER_CALL = 15;       // places a call, the control included (#623's MAX_DIFFS)
export const N_CONTROLS = 10;
export { M, pageText, kn, clusterCI, pairedClusterDiff, levenshtein, foldHan, bodyText };
export const h = (s) => createHash('sha256').update(String(s)).digest('hex');
export const seedOf = (s) => parseInt(h(`${SEED}:${s}`).slice(0, 8), 16);

// ── tokens with their instance (one raw token can give several normalised parts) ──
const preFold = (t) => String(t || '').replace(/ß/g, 'ss').replace(/ẞ/g, 'SS');
const DESCRIPTION_BLOCKS = /<(image-desc|figure|detected-images)\b[^>]*>[\s\S]*?<\/\1>/gi;
const cleanMarkup = (s) => stripWrappers(s || '').replace(DESCRIPTION_BLOCKS, ' ').replace(/->|<-/g, ' ').replace(/<[^>]*>/g, ' ')
  .replace(/&amp;/gi, '&').replace(/&[a-z]{2,8};|&#\d+;/gi, ' ');
/** #623 tokenLines, restated with `inst` (the raw token's running number) so a text can be written back. */
export function tokenLinesI(text, script) {
  const t = cleanMarkup(preFold(text)).replace(/(\p{L})[-¬]\s*\n\s*/gu, '$1');
  const lines = []; let inst = 0;
  for (const line of t.split('\n')) {
    const toks = [];
    for (const raw of line.split(/\s+/).filter(Boolean)) {
      const n = normalizeForScript(raw, script);
      if (!n) continue;
      for (const part of n.split(' ')) toks.push({ raw, norm: part, inst });
      inst++;
    }
    if (toks.length) lines.push(toks);
  }
  return lines;
}

/** #623 fitLine, restated unchanged (not exported there). */
function fitLine(L, C, Cc, charTok) {
  const R = [...L.map((t) => t.norm).join('')];
  const n = Cc.length;
  let prev = new Int32Array(n + 1), cur = new Int32Array(n + 1), ps = new Int32Array(n + 1), cs = new Int32Array(n + 1);
  for (let j = 0; j <= n; j++) ps[j] = j;
  for (let i = 1; i <= R.length; i++) {
    cur[0] = i; cs[0] = 0;
    for (let j = 1; j <= n; j++) {
      const sub = prev[j - 1] + (R[i - 1] === Cc[j - 1] ? 0 : 1), del = prev[j] + 1, ins = cur[j - 1] + 1;
      if (sub <= del && sub <= ins) { cur[j] = sub; cs[j] = ps[j - 1]; } else if (del <= ins) { cur[j] = del; cs[j] = ps[j]; } else { cur[j] = ins; cs[j] = cs[j - 1]; }
    }
    [prev, cur] = [cur, prev]; [ps, cs] = [cs, ps];
  }
  let end = 0; for (let j = 1; j <= n; j++) if (prev[j] < prev[end]) end = j;
  const start = ps[end];
  if (end <= start) return L.map((_, i) => ['del', i, null]);
  const a = charTok[start], b = charTok[end - 1];
  const W = C.slice(a, b + 1), m = L.length, w = W.length;
  const D = Array.from({ length: m + 1 }, (_, i) => { const r = new Float64Array(w + 1); r[0] = i; return r; });
  const T = Array.from({ length: m + 1 }, () => new Uint8Array(w + 1));
  for (let j = 1; j <= w; j++) { D[0][j] = j; T[0][j] = 3; }
  for (let i = 1; i <= m; i++) { T[i][0] = 2; for (let j = 1; j <= w; j++) {
    const x = L[i - 1].norm, y = W[j - 1].norm;
    const sc = x === y ? 0 : Math.min(1, levenshtein(x, y) / Math.max(x.length, y.length)) + 0.001;
    const dg = D[i - 1][j - 1] + sc, up = D[i - 1][j] + 1, lf = D[i][j - 1] + 1;
    if (dg <= up && dg <= lf) { D[i][j] = dg; T[i][j] = 1; } else if (up <= lf) { D[i][j] = up; T[i][j] = 2; } else { D[i][j] = lf; T[i][j] = 3; }
  } }
  const steps = []; let i = m, j = w;
  while (i > 0 || j > 0) {
    const t = T[i][j];
    if (t === 1) { steps.push(['sub', i - 1, a + j - 1]); i--; j--; } else if (t === 2) { steps.push(['del', i - 1, null]); i--; } else { steps.push(['ins', null, a + j - 1]); j--; }
  }
  return { steps: steps.reverse(), a };
}
function edgeEd(r, q, freeStart, freeEnd) {
  if (!freeStart && !freeEnd) return levenshtein(r, q);
  const R = [...r], Q = [...q];
  let prev = Array.from({ length: Q.length + 1 }, (_, j) => (freeStart ? 0 : j)), cur = new Array(Q.length + 1);
  for (let i = 1; i <= R.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= Q.length; j++) cur[j] = Math.min(prev[j - 1] + (R[i - 1] === Q[j - 1] ? 0 : 1), prev[j] + 1, cur[j - 1] + 1);
    [prev, cur] = [cur, prev];
  }
  return freeEnd ? Math.min(...prev) : prev[Q.length];
}
const uniq = (a) => a.filter((x, i) => i === 0 || x !== a[i - 1]);
function fitChars(q, w) {
  let prev = new Int32Array(w.length + 1), cur = new Int32Array(w.length + 1);
  for (let i = 1; i <= q.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= w.length; j++) cur[j] = Math.min(prev[j - 1] + (q[i - 1] === w[j - 1] ? 0 : 1), prev[j] + 1, cur[j - 1] + 1);
    [prev, cur] = [cur, prev];
  }
  let best = Infinity; for (let j = 0; j <= w.length; j++) best = Math.min(best, prev[j]); return best;
}

/**
 * #623 latinDiffs, restated with positions. Each difference also carries:
 *   ref_pos: [a, b) in the reference's flat token list (a == b: the reference has nothing there; a is where to insert)
 *   read_pos: [a, b) in the read's flat token list (likewise).
 * Additions (read text outside every fitted line) carry ref_pos null and ref_line_at (share down the reference).
 */
export function latinDiffsAt(refText, readText, script, { additions = false, window = '' } = {}) {
  const R = tokenLinesI(refText, script), Q = tokenLinesI(readText, script);
  const C = Q.flatMap((l, li) => l.map((t) => ({ ...t, li })));
  const RF = []; const lineStart = []; R.forEach((l, li) => { lineStart.push(RF.length); l.forEach((t) => RF.push({ ...t, li })); });
  const covered = new Uint8Array(C.length);
  const Cc = [], charTok = [];
  C.forEach((t, x) => { for (const ch of t.norm) { Cc.push(ch); charTok.push(x); } });
  const diffs = []; let refLetters = 0;
  R.forEach((L, li) => {
    refLetters += L.reduce((a, t) => a + t.norm.length, 0);
    const fl = fitLine(L, C, Cc, charTok);
    const steps = Array.isArray(fl) ? fl : fl.steps;
    const winA = Array.isArray(fl) ? null : fl.a;
    for (const s of steps) if (s[2] != null) covered[s[2]] = 1;
    let k = 0;
    while (k < steps.length) {
      const s = steps[k];
      if (s[0] === 'sub' && L[s[1]].norm === C[s[2]].norm) { k++; continue; }
      let e = k; while (e < steps.length && !(steps[e][0] === 'sub' && L[steps[e][1]].norm === C[steps[e][2]].norm)) e++;
      const span = steps.slice(k, e);
      const rt = span.filter((x) => x[1] != null).map((x) => L[x[1]]), qt = span.filter((x) => x[2] != null).map((x) => C[x[2]]);
      const rn = rt.map((t) => t.norm).join(''), qn = qt.map((t) => t.norm).join('');
      const ed = edgeEd(rn, qn, k === 0, e === steps.length);
      if (ed > 0) {
        const ctx = (a, b) => L.slice(Math.max(0, a), Math.max(0, b)).map((t) => t.raw);
        const r0 = span.find((x) => x[1] != null)?.[1] ?? (steps.slice(0, k).reverse().find((x) => x[1] != null)?.[1] ?? -1) + 1;
        const q0 = span.find((x) => x[2] != null)?.[2] ?? null;
        const ri = span.filter((x) => x[1] != null).map((x) => x[1]);
        const refPos = ri.length ? [lineStart[li] + ri[0], lineStart[li] + ri[ri.length - 1] + 1] : [lineStart[li] + r0, lineStart[li] + r0];
        const qi = span.filter((x) => x[2] != null).map((x) => x[2]);
        const prevQ = steps.slice(0, k).reverse().find((x) => x[2] != null)?.[2];
        const qa = qi.length ? qi[0] : prevQ != null ? prevQ + 1 : (winA ?? 0);
        const readPos = qi.length ? [qi[0], qi[qi.length - 1] + 1] : [qa, qa];
        diffs.push({ line: li, at: +(li / Math.max(1, R.length)).toFixed(3), ref_raw: uniq(rt.map((t) => t.raw)).join(' '), read_raw: uniq(qt.map((t) => t.raw)).join(' '),
          ref_norm: rt.map((t) => t.norm).join(' '), read_norm: qt.map((t) => t.norm).join(' '), ed, side: 'line',
          read_idx: qt.map((t) => C.indexOf(t)), read_at: q0,
          before: uniq(ctx(r0 - 4, r0)).join(' '), after: uniq(ctx(r0 + rt.length, r0 + rt.length + 4)).join(' '), ref_pos: refPos, read_pos: readPos });
      }
      k = e;
    }
  });
  if (additions) {
    const W = normalizeForScript(preFold(window), script).replace(/ /g, '');
    let j = 0;
    while (j < C.length) {
      if (covered[j]) { j++; continue; }
      let e = j; while (e < C.length && !covered[e]) e++;
      const run = C.slice(j, e), rn = run.map((t) => t.norm).join('');
      const inWindow = W && rn.length >= 3 && fitChars(rn, W) / rn.length <= 0.5;
      if (!inWindow && rn.length) diffs.push({ line: null, at: +(run[0].li / Math.max(1, Q.length)).toFixed(3), ref_raw: '', read_raw: uniq(run.map((t) => t.raw)).join(' '),
        ref_norm: '', read_norm: run.map((t) => t.norm).join(' '), ed: rn.length, side: 'addition', read_idx: run.map((_, x) => j + x), read_at: j,
        before: uniq(C.slice(Math.max(0, j - 4), j).map((t) => t.raw)).join(' '), after: uniq(C.slice(e, e + 4).map((t) => t.raw)).join(' '),
        ref_pos: null, ref_line_at: +(run[0].li / Math.max(1, Q.length)).toFixed(3), read_pos: [j, e] });
      j = e;
    }
  }
  return { diffs, ref_letters: refLetters, ref_tokens: RF, read_tokens: C, ref_lines: R.length };
}

/** #623 hanDiffs restated with positions: w_pos [a, b) in the window W (leaves k-1..k+1 joined), q_pos in the read. */
export function hanDiffsAt(readRaw, pbs, k) {
  const Q = foldHan(bodyText(readRaw));
  const k0 = Math.max(0, k - 1);
  const leaves = pbs.slice(k0, k + 2).map((x) => x.text);
  const W = leaves.join('');
  const s = bodyCer(Q, W, { expected: pbs[k].text.length, ops: true });
  const base = M.hanDiffs(readRaw, pbs, k);
  // positions: redo the traceback of fitAlign (ground-truth-5935) keeping the window column of every step
  const pos = hanRunPositions(Q, W);
  if (pos.length !== s.runs.length) throw new Error('hanDiffsAt: run count differs from bodyCer');
  const diffs = base.diffs.map((d, i) => (d.side === 'omission' ? { ...d, w_pos: null } : { ...d, w_pos: pos[i].w, q_pos: pos[i].q }));
  // the omission: leaf k's uncovered head or tail
  const om = diffs.find((d) => d.side === 'omission');
  if (om) {
    const lk0 = k > 0 ? pbs[k - 1].text.length : 0, lk1 = lk0 + pbs[k].text.length;
    const head = [lk0, Math.max(lk0, Math.min(s.start, lk1))], tail = [Math.min(lk1, Math.max(s.end, lk0)), lk1];
    om.w_pos = head[1] - head[0] >= tail[1] - tail[0] ? head : tail;
  }
  return { ...base, diffs, W, k0, leaves, Q };
}
function hanRunPositions(Q, W) {
  const q = [...Q], w = [...W]; const n = q.length, m = w.length;
  if (!n || !m) return [];
  const tb = new Uint8Array((n + 1) * (m + 1));
  let prev = new Int32Array(m + 1), cur = new Int32Array(m + 1);
  for (let j = 0; j <= m; j++) prev[j] = 0;
  for (let i = 1; i <= n; i++) {
    cur[0] = i; tb[i * (m + 1)] = 2;
    for (let j = 1; j <= m; j++) {
      const dg = prev[j - 1] + (q[i - 1] === w[j - 1] ? 0 : 1), up = prev[j] + 1, lf = cur[j - 1] + 1;
      if (dg <= up && dg <= lf) { cur[j] = dg; tb[i * (m + 1) + j] = 1; } else if (up <= lf) { cur[j] = up; tb[i * (m + 1) + j] = 2; } else { cur[j] = lf; tb[i * (m + 1) + j] = 3; }
    }
    [prev, cur] = [cur, prev];
  }
  let end = 0; for (let j = 1; j <= m; j++) if (prev[j] < prev[end]) end = j;
  const steps = []; let i = n, j = end;
  while (i > 0) {
    const t = tb[i * (m + 1) + j];
    if (t === 1) { steps.push([q[i - 1] === w[j - 1] ? 'eq' : 'sub', i - 1, j - 1]); i--; j--; }
    else if (t === 2 || j === 0) { steps.push(['ins', i - 1, j]); i--; }
    else { steps.push(['del', i, j - 1]); j--; }
  }
  steps.reverse();
  const runs = []; let k = 0;
  while (k < steps.length) {
    if (steps[k][0] === 'eq') { k++; continue; }
    let e = k; while (e < steps.length && steps[e][0] !== 'eq') e++;
    const sp = steps.slice(k, e);
    const wcols = sp.filter((s) => s[0] !== 'ins').map((s) => s[2]), qcols = sp.filter((s) => s[0] !== 'del').map((s) => s[1]);
    const wa = wcols.length ? wcols[0] : sp[0][2], qa = qcols.length ? qcols[0] : sp[0][1];
    runs.push({ w: wcols.length ? [wa, wcols[wcols.length - 1] + 1] : [wa, wa], q: qcols.length ? [qa, qcols[qcols.length - 1] + 1] : [qa, qa] });
    k = e;
  }
  return runs;
}

/** The fields #623 compared on: the restatement must give exactly these. */
export function checkSame(a, b) {
  const keys = ['ref_norm', 'read_norm', 'ed', 'side', 'ref_raw', 'read_raw', 'at'];
  if (a.length !== b.length) return `count ${a.length} vs ${b.length}`;
  for (let i = 0; i < a.length; i++) for (const k of keys) if (JSON.stringify(a[i][k]) !== JSON.stringify(b[i][k])) return `diff ${i} field ${k}: ${JSON.stringify(a[i][k])} vs ${JSON.stringify(b[i][k])}`;
  return null;
}

// ── what an adjudicator says the page prints at a place, and the status of the place ──
export const foldFor = (s, script) => (script === 'han' ? foldHan(String(s || '')) : normalizeForScript(preFold(String(s || '').replace(/^\(nothing\)$/i, '')), script).replace(/ /g, ''));
/**
 * The printed reading an answer names, folded (#623's fold), or null when it names none.
 * d carries ref_raw/read_raw and the labels: refIs is the label the REFERENCE carried in that call.
 * X / Y: that label's reading. "other": the answer's `printed`. "same", "unclear": null (no reading named).
 */
export function readingOf(a, d, refIs, script) {
  if (!a) return null;
  if (a.prints === 'X' || a.prints === 'Y') {
    const raw = a.prints === refIs ? d.refText : d.otherText;
    return { fold: foldFor(raw, script), raw, from: a.prints === refIs ? 'ref' : 'other_side' };
  }
  if (a.prints === 'other') {
    if (a.printed == null || /^\s*$/.test(String(a.printed)) || /unclear|illegible/i.test(String(a.printed))) return null;
    return { fold: foldFor(a.printed, script), raw: String(a.printed), from: 'printed' };
  }
  return null;
}
/**
 * Status of one place from the two answers (Opus, Flash):
 *   corrected   both name a printed reading, the two are equal (folded), and it is not the reference's
 *   convention  both answer "same" (class C)
 *   stands      neither says the reference is wrong: each answer prints the reference's reading or is "same"
 *   unsettled   anything else: they disagree, either is "unclear", or either names "other" with no letters
 */
export function statusOf(d, aO, aF, refIs, script) {
  if (!aO || !aF) return { status: 'unsettled', why: 'unanswered' };
  if (aO.prints === 'unclear' || aF.prints === 'unclear') return { status: 'unsettled', why: 'unclear' };
  if (aO.prints === 'same' && aF.prints === 'same') return { status: 'convention' };
  const refFold = foldFor(d.refText, script);
  const rO = readingOf(aO, d, refIs, script), rF = readingOf(aF, d, refIs, script);
  const saysRef = (a, r) => a.prints === 'same' || (r && r.fold === refFold);
  if (saysRef(aO, rO) && saysRef(aF, rF)) return { status: 'stands' };
  if (rO && rF && rO.fold === rF.fold && rO.fold !== refFold) return { status: 'corrected', reading: rO, reading_flash: rF };
  return { status: 'unsettled', why: (rO && rF) ? 'different readings' : 'one says the reference is wrong, the other does not' };
}

// ── patching ──
/** Latin: replace flat-token ranges of the reference by new raw text; write the text back line by line. */
export function patchLatin(refText, script, patches) {
  const R = tokenLinesI(refText, script);
  const flat = R.flatMap((l, li) => l.map((t) => ({ ...t, li })));
  const lines = R.map(() => []);
  // one slot per flat position: what to emit before it (insertions), and whether it is replaced
  const before = new Map(), replaced = new Map();
  const extraLines = [];
  for (const p of patches) {
    if (p.ref_pos == null) { extraLines.push({ at: p.ref_line_at ?? 1, raw: p.raw }); continue; }
    const [a, b] = p.ref_pos;
    if (a === b) { if (!before.has(a)) before.set(a, []); before.get(a).push(p.raw); continue; }
    for (let x = a; x < b; x++) replaced.set(x, x === a ? p.raw : '');
  }
  let lastInst = -1, lastLine = -1;
  const lineOf = (x) => (x < flat.length ? flat[x].li : (flat.length ? flat[flat.length - 1].li : 0));
  for (let x = 0; x <= flat.length; x++) {
    const li = lineOf(x);
    for (const raw of before.get(x) || []) if (raw) { lines[li]?.push(raw); lastInst = -1; }
    if (x === flat.length) break;
    const t = flat[x];
    if (replaced.has(x)) { const raw = replaced.get(x); if (raw) lines[li].push(raw); lastInst = -1; continue; }
    if (t.inst === lastInst && lastLine === li) continue;   // the second part of one raw token
    lines[li].push(t.raw); lastInst = t.inst; lastLine = li;
  }
  const out = lines.map((l) => l.join(' '));
  extraLines.sort((p, q) => p.at - q.at);
  for (const e of extraLines.reverse()) out.splice(Math.round(e.at * out.length), 0, e.raw);
  return out.join('\n');
}
/** The reference written back with no patch (the base every v2 truth is compared with). */
export const serialiseLatin = (refText, script) => patchLatin(refText, script, []);

/**
 * The raw character span of every token instance of tokenLinesI, on the reference text as it is (no write-back).
 * Emulates tokenLinesI on plain text: ß folded per token, a word broken with a hyphen at a line end joined (its span
 * then runs across the line break). Returns null when the text has markup or entities (then tokenLinesI's cleaning
 * would move offsets) or when the emulation does not give tokenLinesI's tokens exactly.
 */
export function rawSpans(text, script) {
  const s = String(text || '');
  if (/<[^>]*>|->|<-|&amp;|&[a-z]{2,8};|&#\d+;/i.test(s) || stripWrappers(s) !== s) return null;
  const keep = [];   // t index -> s index
  let t = '';
  const re = /(\p{L})[-¬]\s*\n\s*/gu; let last = 0, m;
  while ((m = re.exec(s))) {
    const cut = m.index + m[1].length;
    for (let x = last; x < cut; x++) { t += s[x]; keep.push(x); }
    last = m.index + m[0].length;
  }
  for (let x = last; x < s.length; x++) { t += s[x]; keep.push(x); }
  const insts = [];
  let off = 0;
  for (const line of t.split('\n')) {
    const tr = /\S+/g; let mm;
    while ((mm = tr.exec(line))) {
      const raw = mm[0];
      const n = normalizeForScript(preFold(raw), script);
      if (!n) continue;
      insts.push({ raw: preFold(raw), parts: n.split(' ').length, s0: keep[off + mm.index], s1: keep[off + mm.index + raw.length - 1] + 1 });
    }
    off += line.length + 1;
  }
  const ref = tokenLinesI(text, script).flat();
  const flatInst = []; insts.forEach((x, i) => { for (let k = 0; k < x.parts; k++) flatInst.push(i); });
  if (flatInst.length !== ref.length) return null;
  for (let x = 0; x < ref.length; x++) if (insts[flatInst[x]].raw !== ref[x].raw) return null;
  return { insts, flatInst, text: s };
}
/**
 * Latin: patch the reference text itself at the raw spans of the corrected token ranges (right to left). A range that
 * covers part of a raw token replaces the whole raw token. An insertion goes before the token at its position (after
 * the last token at the end). An addition (no reference position) goes in as its own line at its share down the page.
 * Falls back to the line-by-line write-back (patchLatin) when rawSpans cannot map the text; `mode` says which.
 */
export function patchLatinRaw(refText, script, patches) {
  const R = rawSpans(refText, script);
  if (!R) return { text: patchLatin(refText, script, patches), mode: 'writeback' };
  const { insts, flatInst } = R;
  const edits = [];   // { a, b, str } on the raw text
  const lines = [];
  for (const p of patches) {
    if (p.ref_pos == null) { lines.push(p); continue; }
    const [a, b] = p.ref_pos;
    if (a === b) {
      if (a < flatInst.length) { const s0 = insts[flatInst[a]].s0; edits.push({ a: s0, b: s0, str: p.raw ? `${p.raw} ` : '' }); }
      else { const s1 = insts[insts.length - 1].s1; edits.push({ a: s1, b: s1, str: p.raw ? ` ${p.raw}` : '' }); }
      continue;
    }
    const i0 = flatInst[a], i1 = flatInst[b - 1];
    edits.push({ a: insts[i0].s0, b: insts[i1].s1, str: p.raw || '' });
  }
  edits.sort((x, y) => y.a - x.a || y.b - x.b);
  let s = R.text;
  for (const e of edits) s = s.slice(0, e.a) + e.str + s.slice(e.b);
  if (lines.length) {
    const L2 = s.split('\n');
    for (const e of [...lines].sort((p, q) => q.ref_line_at - p.ref_line_at)) L2.splice(Math.round((e.ref_line_at ?? 1) * L2.length), 0, e.raw);
    s = L2.join('\n');
  }
  return { text: s, mode: 'raw' };
}

/** Han: patch window positions, return the leaves k-1..k+1 patched (an array of texts, same order). */
export function patchHan(leaves, patches) {
  const W = [...leaves.join('')];
  const bounds = []; let o = 0; for (const l of leaves) { bounds.push([o, o + [...l].length]); o += [...l].length; }
  const ins = new Map(), rep = new Map();
  for (const p of patches) {
    const [a, b] = p.w_pos;
    if (a === b) { ins.set(a, (ins.get(a) || '') + p.fold); continue; }
    for (let x = a; x < b; x++) rep.set(x, x === a ? p.fold : '');
  }
  const outLeaves = leaves.map(() => '');
  const leafOf = (x) => { for (let i = 0; i < bounds.length; i++) if (x < bounds[i][1]) return i; return bounds.length - 1; };
  for (let x = 0; x <= W.length; x++) {
    if (ins.has(x)) outLeaves[leafOf(Math.min(x, W.length - 1))] += ins.get(x);
    if (x === W.length) break;
    outLeaves[leafOf(x)] += rep.has(x) ? rep.get(x) : W[x];
  }
  return outLeaves;
}
