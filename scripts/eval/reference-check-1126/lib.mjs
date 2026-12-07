// PRIOR ART: scripts/eval/judge-misses-by-kind-623/lib.mjs (adjudicationPrompt, parseAdjudication, CLASS_RULES,
// plantLatin: imported unchanged; its differences are one read against its reference, here they are the places where
// several routes on one page disagree with each other, fitted to one reference), scripts/eval/judge-reference-v2-1052/
// (corrects a reference set by two families for the judge paper: not the router's sources, no per-route rate, and it
// needs a second family this job does not have), scripts/eval/route-judge-6740/judge.mjs `opusCall` (imported).
// Searched scripts/eval/INDEX.md (lib table) for "recitation", "reference check", "places", "fault".
/**
 * #1126: the reference check of a router CER source. Shared pieces: the fit of an arm's tokens to the reference, the
 * places (runs of reference slots where an arm departs), the seeded draw, the planted controls, the crops, the prompt
 * (623's, listing this page's places and the crop each is in), the interval.
 *
 * A page file (prep-*.mjs / prep_tib.py) is a list of
 *   {source, page_id, book_id, score_cell, image_url, leaf: 'L'|'R'|'S'|null, script: 'han'|'tib'|'latin'|'greek', lang,
 *    ref: [tok], arms: {score_route: [tok]}}   tok = [norm, raw] (raw shown to the adjudicator, norm compared).
 */
import { createHash } from 'node:crypto';
import { plantLatin } from '../judge-misses-by-kind-623/lib.mjs';
import { makeRng } from '../lib/paired-stats.mjs';

export const SEED = 1126;
export const PER_PAGE = 15;
export const N_CONTROLS = 20;
export const CONTROL_BAR = 0.9;
export const RECITATION_LINE = 0.05;
export const Z = 1.645;
export const DRAWS = 4000;
export const h = (s) => createHash('sha256').update(String(s)).digest('hex');
export const rngOf = (s) => makeRng(parseInt(h(`${SEED}:${s}`).slice(0, 8), 16));
const lev = (a, b) => {
  a = [...a]; b = [...b]; if (!a.length) return b.length; if (!b.length) return a.length;
  let p = Array.from({ length: b.length + 1 }, (_, j) => j), c = new Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) { c[0] = i; for (let j = 1; j <= b.length; j++) c[j] = Math.min(p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1), p[j] + 1, c[j - 1] + 1); [p, c] = [c, p]; }
  return p[b.length];
};

/**
 * Fit arm tokens A inside reference tokens R (free start and end in R). Unit costs for Han and Tibetan; for Latin a
 * substitution costs the letter edit share (at most 1), so a misread word pairs with its reading. Returns per reference
 * slot: tok[i] (the arm's token at reference token i, '' if dropped), gap[g] (tokens the arm adds before reference token
 * g, as a list), and the covered reference range [s, e).
 */
export function fit(R, A, script) {
  const n = R.length, m = A.length;
  const sub = script === 'latin' || script === 'greek' ? (a, b) => (a === b ? 0 : Math.min(1, lev(a, b) / Math.max([...a].length, [...b].length))) : (a, b) => (a === b ? 0 : 1);
  const W = n + 1;
  const D = new Float64Array((m + 1) * W), T = new Uint8Array((m + 1) * W);   // 0 diag, 1 up (arm token added), 2 left (ref token dropped)
  for (let i = 1; i <= m; i++) { D[i * W] = i; T[i * W] = 1; }
  for (let i = 1; i <= m; i++) {
    const a = A[i - 1][0];
    for (let j = 1; j <= n; j++) {
      const d = D[(i - 1) * W + j - 1] + sub(R[j - 1][0], a), u = D[(i - 1) * W + j] + 1, l = D[i * W + j - 1] + 1;
      if (d <= u && d <= l) { D[i * W + j] = d; T[i * W + j] = 0; } else if (u <= l) { D[i * W + j] = u; T[i * W + j] = 1; } else { D[i * W + j] = l; T[i * W + j] = 2; }
    }
  }
  let e = 0; for (let j = 0; j <= n; j++) if (D[m * W + j] < D[m * W + e]) e = j;
  const tok = new Array(n).fill(null), gap = Array.from({ length: n + 1 }, () => []);
  let i = m, j = e;
  while (i > 0) {
    const t = j === 0 ? 1 : T[i * W + j];
    if (t === 0) { tok[j - 1] = A[i - 1]; i--; j--; } else if (t === 1) { gap[j].unshift(A[i - 1]); i--; } else { tok[j - 1] = ['', '']; j--; }
  }
  const s = j;
  for (let k = s; k < e; k++) if (tok[k] === null) tok[k] = ['', ''];
  return { tok, gap, s, e, d: D[m * W + e] };
}

const joinOf = (script) => (script === 'latin' || script === 'greek' ? ' ' : script === 'tib' ? '་' : '');
const ctxN = (script) => (script === 'latin' || script === 'greek' ? 4 : script === 'tib' ? 3 : 6);

/**
 * The places of one page. Each arm is fitted; only the reference range every fit covers counts. A place is a maximal run
 * of reference slots where some arm departs from the reference (a gap slot with no addition between two departing tokens
 * joins them). `frame` places are those where the arms' readings are not all the same; `unanimous` places, where every arm
 * reads the same thing against the reference, are counted, not drawn.
 */
export function placesOf(pg) {
  const R = pg.ref, routes = Object.keys(pg.arms).filter((k) => pg.arms[k]?.length);
  const F = Object.fromEntries(routes.map((k) => [k, fit(R, pg.arms[k], pg.script)]));
  const S = Math.max(...routes.map((k) => F[k].s)), E = Math.min(...routes.map((k) => F[k].e));
  if (!(E > S)) return { S, E, routes, places: [], fits: F };
  const J = joinOf(pg.script);
  const depTok = (i) => routes.some((k) => F[k].tok[i][0] !== R[i][0]);
  const depGap = (g) => g > S && g < E && routes.some((k) => F[k].gap[g].length);
  // slots: 2i = gap before token i, 2i+1 = token i
  const slots = [];
  for (let i = S; i < E; i++) { if (i > S) slots.push({ x: 2 * i, dep: depGap(i) }); slots.push({ x: 2 * i + 1, dep: depTok(i) }); }
  const runs = [];
  let cur = null;
  slots.forEach((sl, q) => {
    // a gap slot with no addition between two departing tokens joins them
    const joins = !sl.dep && sl.x % 2 === 0 && cur && slots[q + 1]?.dep;
    if (sl.dep || joins) { if (!cur) cur = { a: sl.x, b: sl.x }; cur.b = sl.x; }
    else if (cur) { runs.push(cur); cur = null; }
  });
  if (cur) runs.push(cur);
  const places = runs.map((r, idx) => {
    const readOf = (k) => { const n = [], raw = []; for (let x = r.a; x <= r.b; x++) { const i = x >> 1; const ts = x % 2 ? [F[k].tok[i]] : F[k].gap[i]; for (const t of ts) if (t[0]) { n.push(t[0]); raw.push(t[1]); } } return { n: n.join(J), raw: raw.join(J) }; };
    const rt = []; for (let x = r.a; x <= r.b; x++) if (x % 2) rt.push(R[x >> 1]);
    const ref = { n: rt.map((t) => t[0]).join(J), raw: rt.map((t) => t[1]).join(J) };
    const reads = Object.fromEntries(routes.map((k) => [k, readOf(k)]));
    const distinct = new Set(Object.values(reads).map((v) => v.n));
    const i0 = r.a >> 1, i1 = (r.b >> 1) + (r.b % 2);
    return { idx, a: r.a, b: r.b, i0, i1, at: +((i0 - S) / Math.max(1, E - S)).toFixed(3), ref, reads,
      frame: distinct.size > 1, unanimous: distinct.size === 1 && !distinct.has(ref.n),
      before: R.slice(Math.max(S, i0 - ctxN(pg.script)), i0).map((t) => t[1]).join(J), after: R.slice(i1, Math.min(E, i1 + ctxN(pg.script))).map((t) => t[1]).join(J) };
  });
  return { S, E, routes, places, fits: F };
}

/** X/Y for a place: the reference's reading and the arms' most common other reading (ties by seed). */
export function readingsOf(p, key) {
  const c = new Map();
  for (const v of Object.values(p.reads)) if (v.n !== p.ref.n) { const o = c.get(v.n) || { n: v.n, raw: v.raw, k: 0 }; o.k++; c.set(v.n, o); }
  const best = [...c.values()].sort((a, b) => b.k - a.k);
  const top = best.filter((x) => x.k === best[0].k);
  const alt = top.length === 1 ? top[0] : top[Math.floor(rngOf(`tie:${key}`)() * top.length)];
  const refIsX = rngOf(`xy:${key}`)() < 0.5;
  return { alt, refIsX, X: refIsX ? p.ref.raw : alt.raw, Y: refIsX ? alt.raw : p.ref.raw };
}

/** Up to PER_PAGE frame places, drawn uniformly without replacement, seeded by 1126:<source>:<page_id>. */
export function drawPlaces(frame, source, pageId) {
  const idx = frame.map((_, i) => i), rng = rngOf(`${source}:${pageId}`);
  for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
  return idx.slice(0, PER_PAGE).sort((a, b) => a - b).map((i) => frame[i]);
}

// ── planted controls ──
export const HAN_PAIRS = ['己已巳', '未末', '日曰', '土士', '大太犬', '人入', '天夭', '刀力', '王玉', '千干', '戊戌戍', '鳥烏', '母毋', '析折', '微徵', '治冶', '矢失', '免兔', '侯候', '崇祟'];
export const TIB_PAIRS = [['ད', 'ང'], ['བ', 'པ'], ['ཙ', 'ཚ'], ['ཅ', 'ཆ'], ['ཏ', 'ཐ'], ['ི', 'ེ'], ['ུ', 'ོ']];
function plantHan(ch, rng) {
  const g = HAN_PAIRS.find((s) => s.includes(ch));
  if (g) { const o = [...g].filter((x) => x !== ch); return o[Math.floor(rng() * o.length)]; }
  return null;
}
/**
 * #1026: a near-glyph change in a Greek word of the reference (the letters print type confuses: ν/υ, κ/χ, ο/σ, τ/γ, η/ν,
 * ε/θ), never on the first letter, on an unaccented letter (an accented one is NFC-composed and has no pair here).
 */
const GREEK_GLYPH = [['ν', 'υ'], ['κ', 'χ'], ['ο', 'σ'], ['τ', 'γ'], ['η', 'ν'], ['ε', 'θ']];
export function plantGreek(word, rng) {
  const w = word.normalize('NFC'), opts = [];
  [...w].forEach((ch, i) => { if (i === 0) return; for (const [a, b] of GREEK_GLYPH) { if (ch === a) opts.push([i, b]); if (ch === b) opts.push([i, a]); } });
  if (!opts.length) return null;
  const cs = [...w], [i, c] = opts[Math.floor(rng() * opts.length)]; cs[i] = c; return cs.join('');
}
function plantTib(syl, rng) {
  const opts = [];
  [...syl].forEach((c, i) => { for (const [a, b] of TIB_PAIRS) { if (c === a) opts.push([i, b]); if (c === b) opts.push([i, a]); } });
  if (!opts.length) return null;
  const [i, c] = opts[Math.floor(rng() * opts.length)], s = [...syl]; s[i] = c; return s.join('');
}
/**
 * One control on a page: a reference token every arm agrees on, >= 3 tokens from any departure; one side changed by a
 * near glyph. side: 'ref' (the reference's reading is the changed one) or 'arm'. Han with no table character on the page:
 * another character of the same page (as #1052).
 */
export function controlOn(pg, pl, side, key) {
  const { S, E, fits, routes } = pl, R = pg.ref, rng = rngOf(`control:${key}`);
  const dep = new Set();
  for (let i = S; i < E; i++) if (routes.some((k) => fits[k].tok[i][0] !== R[i][0] || fits[k].gap[i].length)) dep.add(i);
  const near = (i) => { for (let d = -3; d <= 3; d++) if (dep.has(i + d)) return true; return false; };
  const ok = []; for (let i = S; i < E; i++) if (!near(i)) ok.push(i);
  const shuffled = ok.slice(); for (let i = shuffled.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]; }
  let pick = null, planted = null;
  for (const i of shuffled) {
    const raw = R[i][1];
    if (pg.script === 'latin') { if ([...R[i][0]].length >= 5) planted = plantLatin(raw, rng); }
    else if (pg.script === 'greek') { if ([...R[i][0]].length >= 5) planted = plantGreek(raw, rng); }
    else if (pg.script === 'tib') planted = plantTib(raw, rng);
    else planted = plantHan(raw, rng);
    if (planted && planted !== raw) { pick = i; break; }
  }
  if (pick == null && pg.script === 'han' && shuffled.length) {
    const chars = [...new Set(R.slice(S, E).map((t) => t[1]))];
    pick = shuffled[0]; const o = chars.filter((c) => c !== R[pick][1]); planted = o[Math.floor(rng() * o.length)];
  }
  if (pick == null || !planted) return null;
  const J = joinOf(pg.script), n = ctxN(pg.script);
  const orig = R[pick][1], refIsX = rng() < 0.5;
  const refReading = side === 'ref' ? planted : orig, armReading = side === 'ref' ? orig : planted;
  return { control: true, side, i0: pick, at: +((pick - S) / Math.max(1, E - S)).toFixed(3), orig, planted,
    X: refIsX ? refReading : armReading, Y: refIsX ? armReading : refReading, origIs: (refIsX ? refReading : armReading) === orig ? 'X' : 'Y',
    before: R.slice(Math.max(S, pick - n), pick).map((t) => t[1]).join(J), after: R.slice(pick + 1, Math.min(E, pick + 1 + n)).map((t) => t[1]).join(J) };
}

// ── crops ──
export const BAND_CENTRES = [0.17, 0.33, 0.5, 0.67, 0.83];
export const bandOf = (at) => BAND_CENTRES.reduce((b, c, k) => (Math.abs(c - at) < Math.abs(BAND_CENTRES[b] - at) ? k : b), 0) + 1;
/**
 * page.jpg (long side <= 1600) and band1..band5.jpg (34% of the page each, long side <= 2000) into dir. Horizontal text:
 * a band is a stretch of the height, band1 at the top. Vertical (Han): a stretch of the width, band1 at the right.
 * leaf 'L'/'R': the page is first cut to its left/right half (+5% overlap), the leaf the routes read (#845 leaves).
 */
export async function writeCrops(sharp, buf, dir, script, leaf) {
  const fs = await import('node:fs'), path = await import('node:path');
  let img = sharp(buf).rotate();
  const meta = await img.metadata();
  let W = meta.width, H = meta.height, left = 0;
  if (leaf === 'L' || leaf === 'R') { const w = Math.round(W * 0.55); left = leaf === 'L' ? 0 : W - w; W = w; }
  const base = await sharp(buf).rotate().extract({ left, top: 0, width: W, height: H }).toBuffer();
  await sharp(base).resize({ width: W >= H ? Math.min(W, 1600) : null, height: H > W ? Math.min(H, 1600) : null }).jpeg({ quality: 88 }).toFile(path.join(dir, 'page.jpg'));
  const vertical = script === 'han';
  for (let k = 0; k < 5; k++) {
    const c = BAND_CENTRES[k];
    if (vertical) {
      const bw = Math.round(W * 0.34), x = Math.max(0, Math.min(W - bw, Math.round(W * (1 - c) - bw / 2)));
      await sharp(base).extract({ left: x, top: 0, width: bw, height: H }).resize({ height: Math.min(H, 2000), width: null }).jpeg({ quality: 90 }).toFile(path.join(dir, `band${k + 1}.jpg`));
    } else {
      const bh = Math.round(H * 0.34), y = Math.max(0, Math.min(H - bh, Math.round(H * c - bh / 2)));
      await sharp(base).extract({ left: 0, top: y, width: W, height: bh }).resize({ width: Math.min(W, 2000), height: null }).jpeg({ quality: 90 }).toFile(path.join(dir, `band${k + 1}.jpg`));
    }
  }
  return { width: W, height: H };
}
export function bandsText(script) {
  return script === 'han'
    ? 'Close crops of the same page are in the same folder: ./band1.jpg to ./band5.jpg, each a stretch of 34% of the page\'s width, band1 at the right edge (where the text begins) and band5 at the left; neighbouring crops overlap. Each place below names the crop it should fall in; open it with Read. A place can sit near a crop\'s edge or just outside it: then use the neighbouring crop or the whole page.'
    : 'Close crops of the same page are in the same folder: ./band1.jpg to ./band5.jpg, each a stretch of 34% of the page\'s height, band1 at the top and band5 at the bottom; neighbouring crops overlap. Each place below names the crop it should fall in; open it with Read. A place can sit near a crop\'s edge or just outside it: then use the neighbouring crop or the whole page.';
}
/** 623's prompt, with each listed place followed by the crop it is in (the only change: what it lists). */
export function withCrops(prompt, items) {
  const lines = prompt.split('\n'); let k = 0; const out = [];
  for (const l of lines) { out.push(l); if (/^ {3}Y: "/.test(l) && k < items.length) { out.push(`   crop: ./band${items[k].band}.jpg`); k++; } }
  if (k !== items.length) throw new Error(`crop lines ${k} != items ${items.length}`);
  return out.join('\n');
}

// ── the interval ──
export function wilsonUpper(k, n, z = Z) {
  if (!n) return 1;
  const p = k / n, d = 1 + (z * z) / n, c = p + (z * z) / (2 * n), r = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return Math.min(1, (c + r) / d);
}
/** 95th percentile of the rate over a book-cluster bootstrap: units [{book, k, n}] resampled by book. */
export function bootUpper(units, key, draws = DRAWS) {
  const by = new Map(); for (const u of units) { const o = by.get(u.book) || { k: 0, n: 0 }; o.k += u.k; o.n += u.n; by.set(u.book, o); }
  const B = [...by.values()]; if (!B.length) return 1;
  const rng = rngOf(`boot:${key}`), rs = [];
  for (let d = 0; d < draws; d++) { let k = 0, n = 0; for (let i = 0; i < B.length; i++) { const b = B[Math.floor(rng() * B.length)]; k += b.k; n += b.n; } rs.push(n ? k / n : 0); }
  rs.sort((a, b) => a - b); return rs[Math.floor(0.95 * (rs.length - 1))];
}
