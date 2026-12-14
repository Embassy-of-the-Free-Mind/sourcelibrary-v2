/**
 * The printer's ornament that carries the watermark (#2235, part of #1464).
 *
 * PRIOR ART: scripts/lib/provenance-mark.mjs markImage/detectWatermark — the BLIND page-scan mark
 * (block-pair means, read without the original). Tried on ornaments first and rejected: on flat paper
 * its block nudges show as stripes, a wide ornament gets thin blocks, and it overlays the AI-readers
 * text line; at strengths that stayed invisible it read z≈1–5. scripts/articles/article-epub/ornaments.mjs
 * cuts the house ornament set used here (ink masks, black + alpha) but marks nothing.
 *
 * An ornament is a fixed image we own, so the check can be INFORMED: the detector has the original.
 * Subtracting it removes the picture, leaving only the mark, so the mark can be tiny. The mark is a
 * keyed ±1 pattern over CELL×CELL cells, applied to the INK only (scaled by the mask's alpha), never
 * to the paper: ±3 brightness levels, which the eye cannot tell from the original. Measured on the
 * shipped plate (#2235, 2026-12-13): z 999 as shipped and from inside a PDF, 60.6 after JPEG q40,
 * 13.4 at 800 px, 8.8 at 600 px, 3.6 at 400 px (gone); clean plate and wrong id under 1. Threshold 5.
 *
 * What it cannot do: an ornament deleted from the file takes the mark with it, and it says only
 * "this ornament came from us, id X". Identifying the book is the text's job (#2208).
 */
import crypto from 'crypto';
import sharp from 'sharp';

export const ORNAMENT_CELL = 6;
export const ORNAMENT_DELTA = 3;
export const ORNAMENT_Z_THRESHOLD = 5;
export const ORNAMENT_PAPER = [241, 235, 221];
export const ORNAMENT_INK = [58, 49, 42];

/**
 * The ornament the downloads carry: its source mask, its mark id, and the paper margin (px) baked
 * round it. The bake and the detector both read this, so their geometry cannot drift apart.
 */
export const HOUSE_ORNAMENT = {
  source: 'scripts/articles/article-epub/ornaments/headpiece.png',
  id: 'sl-ornament-1',
  pad: 40,
};

/**
 * The ink mask at `scale`: alpha channel of an ornament PNG (black + alpha), as one byte per pixel,
 * with `pad` px of empty paper added on every side.
 */
export async function loadOrnamentMask(pngPath, scale = 2, { pad = 0 } = {}) {
  const { width } = await sharp(pngPath).metadata();
  const { data, info } = await sharp(pngPath).extractChannel(3).resize(Math.round(width * scale)).raw()
    .toBuffer({ resolveWithObject: true });
  const W = info.width + 2 * pad, H = info.height + 2 * pad;
  const alpha = Buffer.alloc(W * H);
  for (let y = 0; y < info.height; y++) data.copy(alpha, (y + pad) * W + pad, y * info.width, (y + 1) * info.width);
  return { alpha, W, H };
}

/** Keyed ±1 per cell, from an HMAC-SHA256 counter stream. Same key + id → same pattern. */
function cellPattern(key, id, W, H, cell) {
  const cw = Math.ceil(W / cell), n = cw * Math.ceil(H / cell);
  const signs = new Int8Array(n);
  let filled = 0;
  for (let c = 0; filled < n; c++) {
    const h = crypto.createHmac('sha256', key).update(`ornament:${id}:${c}`).digest();
    for (const byte of h) for (let k = 0; k < 8 && filled < n; k++) signs[filled++] = (byte >> k) & 1 ? 1 : -1;
  }
  return (x, y) => signs[Math.floor(y / cell) * cw + Math.floor(x / cell)];
}

/**
 * Render the ornament as an RGBA PNG: ink colour where the mask says ink, transparent paper. With
 * `id` and `key`, the ink carries the mark; without, it is the clean reference. `opaque` lays it on
 * ORNAMENT_PAPER instead: e-readers' dark themes show a transparent image's paper as the dark page,
 * where dark ink all but vanishes, so the downloads carry a cream plate.
 */
export async function renderOrnament(mask, { id, key, delta = ORNAMENT_DELTA, cell = ORNAMENT_CELL, opaque = false } = {}) {
  const { alpha, W, H } = mask;
  if (id && !key) throw new Error('ornament mark: key required');
  const pat = id ? cellPattern(key, id, W, H, cell) : null;
  const rgba = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x, d = pat ? delta * pat(x, y) : 0;
      for (let c = 0; c < 3; c++) rgba[i * 4 + c] = Math.max(0, Math.min(255, ORNAMENT_INK[c] + d));
      rgba[i * 4 + 3] = alpha[i];
    }
  }
  const img = sharp(rgba, { raw: { width: W, height: H, channels: 4 } });
  if (opaque) { const [r, g, b] = ORNAMENT_PAPER; img.flatten({ background: { r, g, b } }); }
  return img.png({ compressionLevel: 9 }).toBuffer();
}

/** Greyscale of an image laid on the ornament's paper colour, at the mask's size. */
async function onPaper(buf, W, H) {
  const [r, g, b] = ORNAMENT_PAPER;
  return sharp(buf).resize(W, H, { fit: 'fill' }).flatten({ background: { r, g, b } }).greyscale().raw().toBuffer();
}

/**
 * Is `found` our ornament carrying `id`? Informed: compares against the clean render of `mask`.
 * `found` may be resized, recompressed, greyscaled or flattened onto any paper; it must be the
 * ornament itself (cropped to it), not a whole page with the ornament somewhere on it.
 * @returns {{present: boolean, z: number, cells: number}}
 */
export async function detectOrnament(found, mask, { id, key, cell = ORNAMENT_CELL }) {
  const { alpha, W, H } = mask;
  const pat = cellPattern(key, id, W, H, cell);
  const [g, ref] = await Promise.all([onPaper(found, W, H), onPaper(await renderOrnament(mask), W, H)]);
  const cw = Math.ceil(W / cell), ch = Math.ceil(H / cell);
  const sum = new Float64Array(cw * ch), cnt = new Uint32Array(cw * ch);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      // Solid ink only: there every copy (on any paper, or a PDF image with its transparency split off)
      // reads ink ±mark, so edges that blend with the paper cannot bias the residual.
      if (alpha[i] < 250) continue;
      const k = Math.floor(y / cell) * cw + Math.floor(x / cell);
      sum[k] += g[i] - ref[i];
      cnt[k]++;
    }
  }
  const v = [];
  for (let k = 0; k < sum.length; k++) {
    if (cnt[k] < 4) continue;
    v.push((sum[k] / cnt[k]) * pat((k % cw) * cell, Math.floor(k / cw) * cell));
  }
  if (v.length < 30) return { present: false, z: 0, cells: v.length };
  const mean = v.reduce((s, x) => s + x, 0) / v.length;
  const sd = Math.sqrt(v.reduce((s, x) => s + (x - mean) ** 2, 0) / (v.length - 1));
  // sd 0: every cell moved by the same amount. Identical to the reference (mean 0) is no mark; every
  // cell moved WITH the pattern is the untouched marked file, capped so z stays a finite number.
  const z = sd === 0 ? (mean > 0 ? 999 : 0) : Math.min(999, mean / (sd / Math.sqrt(v.length)));
  return { present: z > ORNAMENT_Z_THRESHOLD, z: Math.round(z * 100) / 100, cells: v.length };
}
