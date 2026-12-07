// PRIOR ART: scripts/lib/gutter-detect.mjs (detectGutterPixel: the #6101 split's gutter, a brightness valley) and
// scripts/lib/paddle-print-lane.mjs (isSpread, OVERLAP: it cuts each leaf at that gutter with 3 % overlap). On the
// cjk-gpu-cell-845 Korean leaves the overlap let a facing-leaf column into 5 of 24 leaves, and on kor-release-845's
// 23 test spreads detectGutterPixel put the fold 16 % of the width off on one NDL spread ("pixel-high"), which cuts
// the left leaf's inner columns away. The by-eye crops of cjk-gpu-opus-845 (prep.py, crops.json) fixed the leaves
// that were looked at, but cut a text column and the fold strip in half on two of them (kor-release-845 gate 1), and a
// frame-border crop tried here cut the top characters off an IA leaf. So this file does one thing: find the fold.
//
// On a photographed spread of a thread-bound book the fold between the two leaves is a dark vertical band (the binding
// shadow), wider than any printed rule: 10-20 px at a 1,600 px tall analysis scale, against 1-3 px for a column rule
// and 6-9 px for a frame border. The fold is the widest such band in the central third of the spread. Cutting there,
// with no overlap, gives each leaf all of its own columns and none of the facing leaf's. Where no band is wide enough
// (an illustration spread, a flat scan) the caller falls back to detectGutterPixel with the 3 % overlap and records it.
// Pure: takes a greyscale raw buffer (one byte a pixel).

export const FOLD = Object.freeze({
  ROWS: [0.15, 0.85],   // the rows the column profile is taken over (clear of rulers, labels and page edges)
  DARK_SHARE: 0.55,     // a column is "dark" when this share of those rows is below the ink threshold
  MIN_W: 0.004,         // the fold band is at least this share of the spread width (8 px at 2,000)
  MAX_W: 0.03,          // and at most this (wider is photo background, not a fold)
  REGION: [0.33, 0.67], // and its centre lies in this part of the width
});

/** Otsu threshold of a greyscale buffer. */
export function otsu(data) {
  const hist = new Array(256).fill(0);
  for (let i = 0; i < data.length; i++) hist[data[i]]++;
  const n = data.length; let sum = 0; for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sB = 0, wB = 0, best = 0, thr = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue; const wF = n - wB; if (!wF) break;
    sB += t * hist[t]; const mB = sB / wB, mF = (sum - sB) / wF; const v = wB * wF * (mB - mF) ** 2;
    if (v > best) { best = v; thr = t; }
  }
  return thr;
}

/**
 * The fold of a spread: `{ x, band: [a, b], width, thr }` in the buffer's pixels, or null when no dark band of a
 * fold's width lies in the central third. Ties go to the band nearer the centre.
 */
export function foldBand(data, w, h) {
  const thr = Math.min(otsu(data), 170);
  const y0 = Math.round(FOLD.ROWS[0] * h), y1 = Math.round(FOLD.ROWS[1] * h), n = Math.max(1, y1 - y0);
  const dark = new Array(w);
  for (let x = 0; x < w; x++) { let k = 0; for (let y = y0; y < y1; y++) if (data[y * w + x] < thr) k++; dark[x] = k / n >= FOLD.DARK_SHARE; }
  let best = null, a = -1;
  for (let x = 0; x <= w; x++) {
    const on = x < w && dark[x];
    if (on && a < 0) a = x;
    if (!on && a >= 0) {
      const b = x - 1, bw = b - a + 1, c = (a + b) / 2;
      if (bw >= FOLD.MIN_W * w && bw <= FOLD.MAX_W * w && c >= FOLD.REGION[0] * w && c <= FOLD.REGION[1] * w) {
        const off = Math.abs(c - w / 2);
        if (!best || bw > best.width || (bw === best.width && off < Math.abs(best.x - w / 2))) best = { x: Math.round(c), band: [a, b], width: bw, thr };
      }
      a = -1;
    }
  }
  return best;
}
