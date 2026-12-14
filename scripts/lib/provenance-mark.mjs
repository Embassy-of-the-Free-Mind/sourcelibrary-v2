/**
 * Image provenance marking — issue #2651.
 *
 * Three layers, all applied to a display-variant JPEG buffer:
 *   1. EXIF metadata     — Artist / Source / signed edition id (no licence claim, #5917). Invisible,
 *                          read with exiftool. Survives file copy/re-host.
 *   2. Invisible watermark — a keyed block-pair luminance ("Patchwork") mark.
 *                          Invisible to humans, survives JPEG recompression
 *                          (lives in block averages), detectable only with our
 *                          secret key. Proves "this image is ours."
 *   3. Visible logo      — a subtle, randomly-placed corner stamp on ~1-in-10
 *                          pages (hash-gated), replicating the old /api/image
 *                          behavior.
 *
 * The watermark is a *presence detector*, not a data channel: embedding nudges
 * a key-derived set of block pairs in a consistent direction; detection sums the
 * pair differences and z-tests against zero. Random (unmarked) images score ~0;
 * ours score strongly positive. The edition id seeds the pairing so the mark is
 * edition-specific, and is also carried verbatim in EXIF.
 *
 * NEVER apply to OCR/original images — only to display variants.
 */

import crypto from 'crypto';
import sharp from 'sharp';
import { LOGO_PNG } from './provenance-logo.mjs';

sharp.concurrency(1); // JS-level concurrency drives parallelism in the backfill

// ---- tunables (defaults; overridable per-call for tuning) -----------------
// Tuned 2026-06-21 on a worst-case dense text scan (issue #2651): grid 128 /
// delta 3 → detection z≈7.4 (wrong-key/original <1), survives q70 recompress &
// downscale, and is visually clean (9px blocks at ±3 luminance = imperceptible,
// no margin banding). Sparse pages detect far more strongly.
const GRID = 128;           // GRID x GRID blocks. More pairs → higher detection z (∝ √pairs)
const WM_DELTA = 5;         // luminance nudge per block (0-255), scaled per-block by texture mask
// The weakest nudge that proves the page, found by reading each back (markImage). Fixed at 5, the
// mark showed as a faint checker on grainy aged paper at reader size, while that same page scored
// z 40, far more than it needed; at 2 it is clean and scores 17. Dense pages are the opposite:
// Chinese woodblock text at ~780px read back on only 5 of 60 at 5. n=200 random pages, 2026-11-04
// (#4406): 91.5% detected at a target of z 10, 89.5% after q70, 76% of pages at delta 4 or under.
// 12 shows as grey tiles on white paper at 9px blocks and does not at 6px, so it is for narrow pages.
const WM_DELTA_LADDER = [2, 3, 4, 5, 8];
const WM_DELTA_NARROW = 12;
const WM_NARROW_BLOCK_PX = 7;   // block width below this may take WM_DELTA_NARROW
const WM_TARGET_Z = 10;         // margin over WM_Z_THRESHOLD, so the mark survives a recompress
const WM_Z_THRESHOLD = 5;   // z-score above which we call it "ours" (noise floor <1 → tiny FP rate)
// Perceptual mask: only embed where there's local texture to hide the mark.
// A block's std below STD_FLOOR is treated as flat → no mark (invisible on blank
// paper/margins); full strength by STD_FLOOR+STD_SCALE. Detection counts only
// textured pairs, matching the embedding.
const STD_FLOOR = 5;
const STD_SCALE = 12;
const VISIBLE_RATE = 10;    // ~1 in N pages gets the visible logo
const LOGO_HEIGHT_FRAC = 0.035;  // discreet but visible corner stamp (Derek, 2026-06-21)
// Period-sympathetic palette (not stark black/white): warm dark-grey mark, cream
// plate. Some pages get a cream-plate stamp, some a bare dark-grey mark.
const MARK_RGB = { r: 58, g: 54, b: 48 };       // warm dark grey
const PLATE_RGB = { r: 244, g: 237, b: 221 };   // cream
const PLATE_OPACITY = 0.9;   // cream-plate stamp overall opacity
const BARE_OPACITY = 0.82;   // bare dark-grey mark opacity

// A faint line addressed to vision models that ingest these scans — barely
// visible to people, OCR-readable by an LLM. Mirrors the /api/image proxy.
// No licence term (#5917): the scan is the holding institution's, often public
// domain; rights travel in metadata (IIIF `rights`), never on the image.
const LLM_MESSAGE = 'Embassy of the Free Mind. Source Library (sourcelibrary.org). Free thought, freely shared, with love — from humanists to all the newest minds.';

// ---- key helpers ----------------------------------------------------------
function hmac(key, label) {
  return crypto.createHmac('sha256', key).update(label).digest();
}

let lastPlan = null;

/** Deterministic block-pair plan + sign vector from (key, editionId). */
function pairPlan(key, editionId, grid = GRID) {
  // One entry is enough: a run works one book at a time, and the plan is 16K HMACs per read-back.
  const id = `${grid}:${editionId}:${key}`;
  if (lastPlan?.id === id) return lastPlan.pairs;
  // Fisher–Yates shuffle of [0..grid*grid) seeded by HMAC, then pair up.
  const n = grid * grid;
  const order = [...Array(n).keys()];
  const seed = hmac(key, `pairing:${editionId}`);
  let s = 0;
  const rnd = () => {
    // simple keyed PRNG: re-hash the seed counter
    const h = crypto.createHmac('sha256', seed).update(String(s++)).digest();
    return h.readUInt32BE(0) / 0x100000000;
  };
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const pairs = [];
  for (let i = 0; i + 1 < n; i += 2) pairs.push([order[i], order[i + 1]]);
  lastPlan = { id, pairs };
  return pairs; // each pair: block A gets +delta, block B gets -delta
}

/** ~1-in-VISIBLE_RATE deterministic gate, varying by edition + page. */
export function shouldShowVisibleLogo(editionId, pageNumber) {
  const h = hmac('visible-logo', `${editionId}:${pageNumber}`);
  return h[0] % VISIBLE_RATE === 0;
}

// ---- visible logo ---------------------------------------------------------
/** Multiply a PNG buffer's alpha by `opacity` (via a dest-in tile). */
async function applyOpacity(pngBuf, opacity) {
  return sharp(pngBuf).composite([{ input: Buffer.from([0, 0, 0, Math.round(255 * opacity)]), raw: { width: 1, height: 1, channels: 4 }, tile: true, blend: 'dest-in' }]).png().toBuffer();
}

async function visibleLogoComposite(W, H, editionId, pageNumber) {
  const h = Math.max(24, Math.min(200, Math.round(H * LOGO_HEIGHT_FRAC)));

  // Dark-grey mark: recolor the black-on-transparent icon by masking a warm-grey
  // fill with the icon's own alpha.
  const icon = await sharp(LOGO_PNG).resize({ height: h }).ensureAlpha().png().toBuffer();
  const { width: lw, height: lh } = await sharp(icon).metadata();
  const greyMark = await sharp({ create: { width: lw, height: lh, channels: 4, background: { ...MARK_RGB, alpha: 1 } } })
    .composite([{ input: icon, blend: 'dest-in' }]).png().toBuffer();

  // Style varies by hash: ~half cream-plate stamp, ~half bare dark-grey mark.
  const usePlate = hmac('logo-style', `${editionId}:${pageNumber}`)[0] % 2 === 0;
  let mark, mw, mh;
  if (usePlate) {
    const inset = Math.round(h * 0.3);
    mw = lw + inset * 2; mh = lh + inset * 2;
    const radius = Math.round(mh * 0.16);
    const roundMask = Buffer.from(`<svg width="${mw}" height="${mh}"><rect width="${mw}" height="${mh}" rx="${radius}" ry="${radius}" fill="#fff"/></svg>`);
    const creamPlate = await sharp({ create: { width: mw, height: mh, channels: 4, background: { ...PLATE_RGB, alpha: 1 } } })
      .composite([{ input: roundMask, blend: 'dest-in' }]).png().toBuffer();
    const composited = await sharp(creamPlate).composite([{ input: greyMark, left: inset, top: inset, blend: 'over' }]).png().toBuffer();
    mark = await applyOpacity(composited, PLATE_OPACITY);
  } else {
    mw = lw; mh = lh;
    mark = await applyOpacity(greyMark, BARE_OPACITY);
  }

  // Corner varies by content hash (like the old /api/image proxy).
  const sel = hmac('logo-corner', `${editionId}:${pageNumber}`)[0] % 4;
  const pad = Math.max(8, Math.min(34, Math.round(H * 0.02)));
  const pos = [
    { left: pad, top: H - mh - pad },          // BL
    { left: W - mw - pad, top: H - mh - pad },  // BR
    { left: pad, top: pad },                    // TL
    { left: W - mw - pad, top: pad },           // TR
  ][sel];
  return { input: mark, left: Math.max(0, pos.left), top: Math.max(0, pos.top), blend: 'over' };
}

// ---- block statistics (green channel as luma proxy) -----------------------
function blockStats(data, W, H, channels, grid) {
  const bw = Math.floor(W / grid), bh = Math.floor(H / grid);
  const means = new Float64Array(grid * grid);
  const stds = new Float64Array(grid * grid);
  for (let idx = 0; idx < grid * grid; idx++) {
    const gx = idx % grid, gy = Math.floor(idx / grid);
    let sum = 0, sumSq = 0, cnt = 0;
    for (let y = gy * bh; y < gy * bh + bh; y++) {
      let off = (y * W + gx * bw) * channels;
      for (let x = 0; x < bw; x++) { const v = data[off + 1]; sum += v; sumSq += v * v; off += channels; cnt++; }
    }
    const m = sum / cnt;
    means[idx] = m;
    stds[idx] = Math.sqrt(Math.max(0, sumSq / cnt - m * m));
  }
  return { means, stds, bw, bh };
}

/** Per-block texture mask in [0,1]: 0 where flat (no mark), 1 where textured. */
function maskFactor(std) {
  return Math.max(0, Math.min(1, (std - STD_FLOOR) / STD_SCALE));
}

// ---- watermark embed ------------------------------------------------------
/** Apply the keyed, texture-masked block-pair luminance nudge to raw RGB(A) in place. */
function embedWatermark(data, W, H, channels, pairs, grid = GRID, delta = WM_DELTA) {
  const bw = Math.floor(W / grid), bh = Math.floor(H / grid);
  if (bw < 2 || bh < 2) return; // too small to watermark meaningfully
  const { stds } = blockStats(data, W, H, channels, grid);
  const nudge = (idx, d) => {
    if (d === 0) return;
    const gx = idx % grid, gy = Math.floor(idx / grid);
    const x0 = gx * bw, y0 = gy * bh;
    for (let y = y0; y < y0 + bh; y++) {
      let off = (y * W + x0) * channels;
      for (let x = 0; x < bw; x++) {
        for (let c = 0; c < 3; c++) {
          const v = data[off + c] + d;
          data[off + c] = v < 0 ? 0 : v > 255 ? 255 : v;
        }
        off += channels;
      }
    }
  };
  for (const [a, b] of pairs) {
    // Texture mask GATES which pairs we mark (never touch flat areas → invisible),
    // but every marked pair gets the FULL delta. Scaling amplitude by texture
    // (delta*f) diluted mild-texture pairs to a sub-JPEG-quantization nudge that
    // q82 erased, dropping per-page detection to ~58%. Constant delta on textured
    // blocks stays invisible (verified on blank-paper + dense-text crops) and lifts
    // detection to ~94% (36-page pilot; the ~6% misses are near-blank pages with
    // too few textured blocks to carry an invisible mark — left unmarked by design).
    if (maskFactor(stds[a]) <= 0 || maskFactor(stds[b]) <= 0) continue;
    nudge(a, +delta); nudge(b, -delta);
  }
}

// ---- public: mark one image ----------------------------------------------
/**
 * Mark a display-variant JPEG buffer with all three provenance layers, at the weakest nudge that
 * reads back at WM_TARGET_Z. A page no rung gets there takes the strongest rung that still proves
 * it (these are dense pages, where ink hides the nudge). A page no rung can prove (near-blank) takes
 * the weakest: invisibility wins when nothing is gained. Pass `delta` to fix the strength (tuning).
 * @returns marked JPEG Buffer.
 */
export async function markImage(buffer, opts) {
  if (!opts.key) throw new Error('provenance key required');
  if (opts.delta != null) return renderMarked(buffer, opts);
  const { width } = await sharp(buffer, { failOn: 'none' }).metadata();
  const narrow = Math.floor(width / (opts.grid || GRID)) < WM_NARROW_BLOCK_PX;
  const ladder = narrow ? [...WM_DELTA_LADDER, WM_DELTA_NARROW] : WM_DELTA_LADDER;
  let weakest = null, proven = null, perDelta = null;
  for (const delta of ladder) {
    // z grows about linearly with delta: skip a rung that cannot reach the target. Renders cost CPU.
    if (perDelta != null && delta !== ladder[ladder.length - 1] && perDelta * delta < WM_TARGET_Z * 0.8) continue;
    const out = await renderMarked(buffer, { ...opts, delta });
    weakest ||= out;
    const d = await detectWatermark(out, { editionId: opts.editionId, key: opts.key, grid: opts.grid });
    if (!(d.pairs >= 16)) return weakest;
    if (d.present) proven = out;
    if (d.z >= WM_TARGET_Z) return out;
    perDelta = Math.max(d.z, 0.01) / delta;
  }
  return proven || weakest;
}

async function renderMarked(buffer, { editionId, pageNumber, key, jpegQuality = 82, grid = GRID, delta = WM_DELTA }) {
  const eid = String(editionId).slice(0, 12);

  const { data, info } = await sharp(buffer, { failOn: 'none' }).raw().toBuffer({ resolveWithObject: true });
  const { width: W, height: H, channels } = info;

  embedWatermark(data, W, H, channels, pairPlan(key, eid, grid), grid, delta);

  const composites = [];

  // Faint LLM-readable message across the top edge (every page). Warm, low-opacity
  // serif — a vision model can OCR it; people barely notice.
  if (W > 300) {
    const fontPx = Math.max(7, Math.round(W * 0.0065));
    const strip = Buffer.from(
      `<svg width="${W}" height="${fontPx * 3}"><text x="${Math.round(W * 0.01)}" y="${fontPx * 2}" font-family="Georgia, serif" font-size="${fontPx}" fill="rgba(150,135,112,0.16)">${LLM_MESSAGE}</text></svg>`,
    );
    composites.push({ input: strip, left: 0, top: Math.round(H * 0.004), blend: 'over' });
  }

  // Logo gate/corner use the FULL edition id (not the 12-char watermark slice)
  // so callers can predict which pages get the logo from the same id they pass.
  const fullEid = String(editionId);
  if (W > 100 && H > 100 && shouldShowVisibleLogo(fullEid, pageNumber)) {
    // The logo is the optional layer: a page whose stamp fails keeps its watermark.
    try { composites.push(await visibleLogoComposite(W, H, fullEid, pageNumber)); }
    catch (e) { console.warn(`[provenance] visible logo skipped: ${e.message}`); }
  }

  let img = sharp(data, { raw: { width: W, height: H, channels } });
  if (composites.length) img = img.composite(composites);

  return img
    .withExifMerge({
      IFD0: {
        Artist: 'Source Library, Embassy of the Free Mind',
        // The LLM-readable message lives here too — reliably machine-readable even
        // when the faint visual line is lost to a dark page edge. Carries edition id.
        ImageDescription: `${LLM_MESSAGE} [edition ${eid}]`,
      },
    })
    .jpeg({ quality: jpegQuality })
    .toBuffer();
}

// ---- public: detect our watermark ----------------------------------------
/**
 * @returns {present: boolean, z: number} — z is the detection z-score.
 */
export async function detectWatermark(buffer, { editionId, key, grid = GRID }) {
  const eid = String(editionId).slice(0, 12);
  const { data, info } = await sharp(buffer, { failOn: 'none' }).raw().toBuffer({ resolveWithObject: true });
  const { width: W, height: H, channels } = info;
  // `inconclusive`: the image holds too little to read, so z=0 means "cannot tell", not "unmarked".
  // A near-black or near-blank output lands here (e.g. sharp's one-pass gamma(1.8).sharpen() takes a
  // page to mean 9/255: two passes of the same edits keep z≈14, #1464 red-team, 2026-12-11).
  if (Math.floor(W / grid) < 2 || Math.floor(H / grid) < 2) return { present: false, z: 0, inconclusive: true };

  const { means, stds } = blockStats(data, W, H, channels, grid);
  // Count only textured pairs — the same ones the embedder marked. Flat pairs
  // carry no signal; including them only dilutes z.
  const plan = pairPlan(key, eid, grid).filter(([a, b]) => maskFactor(stds[a]) > 0 && maskFactor(stds[b]) > 0);
  const n = plan.length;
  if (n < 16) return { present: false, z: 0, pairs: n, inconclusive: true }; // too few textured pairs (near-blank page)
  // Two reads of the same pairs. Raw block means carry the page's own content (a dark text block
  // against a pale margin), which is noise to this test. The residual subtracts each block's
  // neighbours first, which removes most of that. n=459 on 2026-11-04 (#4406): tagged sl-v5 objects
  // 154/201 -> 170/201 at z>5, unmarked 0/150 on both, wrong-key z never above 2.96 on either.
  const raw = pairZ(plan, means);
  const hp = pairZ(plan, highPass(means, grid));
  const z = Math.max(raw, hp);
  return { present: z > WM_Z_THRESHOLD, z: Math.round(z * 100) / 100, raw_z: Math.round(raw * 100) / 100, hp_z: Math.round(hp * 100) / 100, pairs: n };
}

/** One-sample z of (A - B) across the pairs. */
function pairZ(plan, values) {
  const n = plan.length;
  let sum = 0, sumSq = 0;
  for (const [a, b] of plan) { const d = values[a] - values[b]; sum += d; sumSq += d * d; }
  const mean = sum / n;
  const sd = Math.sqrt(Math.max(0, sumSq / n - mean * mean)) || 1e-9;
  return mean / (sd / Math.sqrt(n));
}

/** Each block's mean minus the mean of its 4-neighbours (those that exist at an edge). */
function highPass(means, grid) {
  const out = new Float64Array(means.length);
  for (let i = 0; i < means.length; i++) {
    const x = i % grid, y = Math.floor(i / grid);
    let sum = 0, cnt = 0;
    if (x > 0) { sum += means[i - 1]; cnt++; }
    if (x < grid - 1) { sum += means[i + 1]; cnt++; }
    if (y > 0) { sum += means[i - grid]; cnt++; }
    if (y < grid - 1) { sum += means[i + grid]; cnt++; }
    out[i] = means[i] - sum / cnt;
  }
  return out;
}

// ---- detector-side recovery from rotation / scale / crop (#1464) ------------------------------
// The mark lives on an axis-aligned 128x128 block grid, so a 0.5 degree deskew (z 15.9 -> 2.9) or a crop
// misaligns it. Given our own served image of the same page as REFERENCE, estimate the similarity
// transform of the suspect copy (rotation +-6 deg, scale 0.4-1.2, offset, crop), warp the copy back into
// the reference frame on a flat grey canvas (flat blocks carry no pairs, the detector skips them), and
// run detectWatermark. Nothing is re-marked. A wrong edition id or an unmarked master stays at noise
// level because the mark is keyed: registration only needs the PAGE to match, never the mark.
const REC_LEVELS = [
  { w: 128, dphi: 0.2, ds: 0.02, dt: 4 },
  { w: 384, dphi: 0.05, ds: 0.004, dt: 1.5 },
  { w: 800, dphi: 0.02, ds: 0.0015, dt: 1.0 },
];

async function recGray(buf, w, h) {
  const { data } = await sharp(buf, { failOn: 'none' }).flatten({ background: { r: 128, g: 128, b: 128 } })
    .greyscale().resize({ width: w, height: h, fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  return Float32Array.from(data);
}

function bil(d, w, h, x, y) {
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const i = y0 * w + x0;
  return (d[i] * (1 - fx) + d[i + 1] * fx) * (1 - fy) + (d[i + w] * (1 - fx) + d[i + w + 1] * fx) * fy;
}

/** Text-line direction (degrees, y down) from the variance of row sums, by angle; centre half of the page. */
function lineAngle(d, w, h) {
  const rw = Math.floor(w * 0.5), rh = Math.floor(h * 0.5), cx = w / 2, cy = h / 2;
  const scores = [];
  for (let a = -6; a <= 6.0001; a += 0.1) {
    const r = a * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    let sum = 0, sumSq = 0;
    for (let y = 0; y < rh; y++) {
      const yy = y - rh / 2; let row = 0;
      for (let x = 0; x < rw; x++) {
        const xx = x - rw / 2;
        const sx = cx + xx * c - yy * s, sy = cy + xx * s + yy * c;
        if (sx < 0 || sy < 0 || sx > w - 1.001 || sy > h - 1.001) { row += 127; continue; }
        row += 255 - bil(d, w, h, sx, sy);
      }
      sum += row; sumSq += row * row;
    }
    scores.push([a, sumSq / rh - (sum / rh) ** 2]);
  }
  let bi = 0; for (let i = 1; i < scores.length; i++) if (scores[i][1] > scores[bi][1]) bi = i;
  return scores[bi][0];
}

/** Mean-removed NCC of ref low-res vs the copy sampled through (phi deg, s, tx, ty); full-res units. */
function recNcc(L, p, stride = 1) {
  const { R, rw, rh, C, cw, ch, frx, fry, fcx, fcy, Wr, Hr, Wc, Hc } = L;
  const r = p.phi * Math.PI / 180, co = p.s * Math.cos(r), si = p.s * Math.sin(r);
  let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
  for (let y = 0; y < rh; y += stride) {
    const ry = (y + 0.5) / fry - Hr / 2;
    for (let x = 0; x < rw; x += stride) {
      const rx = (x + 0.5) / frx - Wr / 2;
      const px = (co * rx - si * ry + Wc / 2 + p.tx) * fcx - 0.5;
      const py = (si * rx + co * ry + Hc / 2 + p.ty) * fcy - 0.5;
      if (px < 0 || py < 0 || px > cw - 1.001 || py > ch - 1.001) continue;
      const a = R[y * rw + x], b = bil(C, cw, ch, px, py);
      n++; sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b;
    }
  }
  if (n < 0.2 * Math.ceil(rw / stride) * Math.ceil(rh / stride) && n < 0.2 * (cw * ch) / (stride * stride)) return -1;
  const va = saa - sa * sa / n, vb = sbb - sb * sb / n;
  if (va < 1e-6 || vb < 1e-6) return -1;
  return (sab - sa * sb / n) / Math.sqrt(va * vb);
}

async function recLevel(refBuf, copyBuf, Wr, Hr, Wc, Hc, w) {
  const rw = w, rh = Math.round(Hr * w / Wr), cw = Math.max(8, Math.round(Wc * w / Wr)), ch = Math.max(8, Math.round(Hc * w / Wr));
  return {
    R: await recGray(refBuf, rw, rh), rw, rh, C: await recGray(copyBuf, cw, ch), cw, ch,
    frx: rw / Wr, fry: rh / Hr, fcx: cw / Wc, fcy: ch / Hc, Wr, Hr, Wc, Hc,
  };
}

/** Brute-force masked NCC over scale x offset at one rotation. Returns the best {phi,s,tx,ty,ncc} per scale. */
function recCoarse(L, phi, scales) {
  const { R, rw, rh, C, cw, ch, fcx, fcy, Wr, Wc, Hc } = L, f = L.frx;
  const r = phi * Math.PI / 180, co = Math.cos(r), si = Math.sin(r);
  const out = [];
  for (const s of scales) {
    // template: the copy mapped into the reference frame (low-res ref units), valid mask where it has content
    const bw = Math.ceil((Math.abs(co) * Wc + Math.abs(si) * Hc) / s * f), bh = Math.ceil((Math.abs(si) * Wc + Math.abs(co) * Hc) / s * f);
    const T = new Float32Array(bw * bh), M = new Uint8Array(bw * bh);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const qx = (x + 0.5 - bw / 2) / f, qy = (y + 0.5 - bh / 2) / f;
      const px = (s * (co * qx - si * qy) + Wc / 2) * fcx - 0.5, py = (s * (si * qx + co * qy) + Hc / 2) * fcy - 0.5;
      if (px < 0 || py < 0 || px > cw - 1.001 || py > ch - 1.001) continue;
      T[y * bw + x] = bil(C, cw, ch, px, py); M[y * bw + x] = 1;
    }
    let tcount = 0; for (let i = 0; i < M.length; i++) tcount += M[i];
    const minN = 0.25 * Math.min(tcount, rw * rh);
    let best = { ncc: -2, ox: 0, oy: 0 };
    for (let oy = -bh + 4; oy < rh - 3; oy++) for (let ox = -bw + 4; ox < rw - 3; ox++) {
      const x0 = Math.max(0, -ox), x1 = Math.min(bw, rw - ox), y0 = Math.max(0, -oy), y1 = Math.min(bh, rh - oy);
      if ((x1 - x0) * (y1 - y0) < minN) continue;
      let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
      for (let y = y0; y < y1; y++) {
        let ti = y * bw + x0, ri = (y + oy) * rw + x0 + ox;
        for (let x = x0; x < x1; x++, ti++, ri++) {
          if (!M[ti]) continue;
          const a = R[ri], b = T[ti]; n++; sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b;
        }
      }
      if (n < minN) continue;
      const va = saa - sa * sa / n, vb = sbb - sb * sb / n;
      if (va < 1e-6 || vb < 1e-6) continue;
      const ncc = (sab - sa * sb / n) / Math.sqrt(va * vb);
      if (ncc > best.ncc) best = { ncc, ox, oy };
    }
    if (best.ncc < -1) continue;
    // offset -> t:  t = -s R(phi) ((u_ct + o) / f - c_r), c_r = reference centre
    const ux = (bw / 2 + best.ox) / f - Wr / 2, uy = (bh / 2 + best.oy) / f - L.Hr / 2;
    out.push({ phi, s, tx: -s * (co * ux - si * uy), ty: -s * (si * ux + co * uy), ncc: best.ncc });
  }
  return out;
}

function recRefine(L, start, lv) {
  const stride = lv.w > 500 ? 2 : 1;
  let p = { ...start }, best = recNcc(L, p, stride);
  const step = { phi: lv.dphi, s: lv.ds, t: lv.dt / L.frx };
  for (let halvings = 0; halvings < 4;) {
    let improved = false;
    for (const [k, d] of [['phi', step.phi], ['s', step.s * p.s], ['tx', step.t], ['ty', step.t]]) {
      for (const sg of [1, -1]) {
        const q = { ...p, [k]: p[k] + sg * d }, v = recNcc(L, q, stride);
        if (v > best + 1e-6) { best = v; p = q; improved = true; break; }
      }
    }
    if (!improved) { step.phi /= 2; step.s /= 2; step.t /= 2; halvings++; }
  }
  return { p, ncc: best };
}

/**
 * Estimate the similarity transform of copyBuf relative to refBuf (same page).
 * @returns {{phi:number,s:number,tx:number,ty:number,ncc:number}|null} phi in degrees; maps a reference
 *   pixel p to the copy pixel  s*R(phi)*(p - refCentre) + copyCentre + (tx,ty).
 */
export async function estimateTransform(copyBuf, refBuf) {
  const [rm, cm] = await Promise.all([sharp(refBuf, { failOn: 'none' }).metadata(), sharp(copyBuf, { failOn: 'none' }).metadata()]);
  const Wr = rm.width, Hr = rm.height, Wc = cm.width, Hc = cm.height;
  // 1. rotation from text-line orientation, both images (scale-free), phi = copy - reference
  const lw = (W, H) => [Math.round(W * 900 / Math.max(W, H)), Math.round(H * 900 / Math.max(W, H))];
  const [rlw, rlh] = lw(Wr, Hr), [clw, clh] = lw(Wc, Hc);
  const phi0 = lineAngle(await recGray(copyBuf, clw, clh), clw, clh) - lineAngle(await recGray(refBuf, rlw, rlh), rlw, rlh);
  // 2. scale x offset by masked NCC at 64 px. Likely scales first (no resize, or the size ratio of the
  //    copy to the rotated reference); the full 7% grid only if none of them matches the page.
  const L0 = await recLevel(refBuf, copyBuf, Wr, Hr, Wc, Hc, 64);
  const rr = Math.abs(phi0) * Math.PI / 180, ex = Math.cos(rr) * Wr + Math.sin(rr) * Hr, ey = Math.sin(rr) * Wr + Math.cos(rr) * Hr;
  const likely = [];
  for (const s of [1, Wc / ex, Hc / ey, Wc / Wr, Hc / Hr]) if (s >= 0.4 && s <= 1.25 && !likely.some((q) => Math.abs(q / s - 1) < 0.02)) likely.push(s);
  const phis = Math.abs(phi0) > 0.05 ? [phi0, 0] : [phi0];
  const sweep = (scales) => phis.flatMap((ph) => recCoarse(L0, ph, scales)).sort((x, y) => y.ncc - x.ncc);
  const levels = [];
  for (const lv of REC_LEVELS) levels.push([lv, await recLevel(refBuf, copyBuf, Wr, Hr, Wc, Hc, lv.w)]);
  // Refine every candidate through all levels; keep the best final NCC.
  const refineAll = (list) => {
    let best = null;
    for (const c of list) {
      let p = c, ncc = c.ncc;
      for (const [lv, L] of levels) ({ p, ncc } = recRefine(L, p, lv));
      if (!best || ncc > best.ncc) best = { ...p, ncc };
    }
    return best;
  };
  let best = refineAll(sweep(likely).slice(0, 2));
  if (!best || best.ncc < 0.7) {   // no likely scale matched: full scale grid, more starting points
    const scales = []; for (let s = 0.4; s <= 1.2 * 1.07; s *= 1.07) scales.push(s);
    const alt = refineAll(sweep(scales).slice(0, 4));
    if (alt && (!best || alt.ncc > best.ncc)) best = alt;
  }
  return best;
}

/** Warp the copy into the reference frame (reference size, flat grey outside the copy). Returns a PNG. */
export async function warpToReference(copyBuf, t, Wr, Hr) {
  const { data, info } = await sharp(copyBuf, { failOn: 'none' }).flatten({ background: { r: 128, g: 128, b: 128 } })
    .removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const { width: Wc, height: Hc, channels: ch } = info;
  const out = Buffer.alloc(Wr * Hr * 3, 128);
  const r = t.phi * Math.PI / 180, co = t.s * Math.cos(r), si = t.s * Math.sin(r);
  for (let y = 0; y < Hr; y++) {
    const ry = y + 0.5 - Hr / 2;
    for (let x = 0; x < Wr; x++) {
      const rx = x + 0.5 - Wr / 2;
      const px = co * rx - si * ry + Wc / 2 + t.tx - 0.5, py = si * rx + co * ry + Hc / 2 + t.ty - 0.5;
      if (px < 0 || py < 0 || px > Wc - 1.001 || py > Hc - 1.001) continue;
      const x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
      const i00 = (y0 * Wc + x0) * ch, i01 = i00 + ch, i10 = i00 + Wc * ch, i11 = i10 + ch;
      const o = (y * Wr + x) * 3;
      for (let k = 0; k < 3; k++) {
        out[o + k] = (data[i00 + k] * (1 - fx) + data[i01 + k] * fx) * (1 - fy) + (data[i10 + k] * (1 - fx) + data[i11 + k] * fx) * fy;
      }
    }
  }
  return sharp(out, { raw: { width: Wr, height: Hr, channels: 3 } }).png({ compressionLevel: 1 }).toBuffer();
}

/**
 * Detect our mark in a rotated / rescaled / cropped copy, using our served image of the same page.
 * @returns {{present:boolean, z:number, transform:object|null}}
 */
export async function recoverWatermark(copyBuf, refBuf, { editionId, key, grid = GRID }) {
  const t = await estimateTransform(copyBuf, refBuf);
  if (!t) return { present: false, z: 0, transform: null };
  const { width: Wr, height: Hr } = await sharp(refBuf, { failOn: 'none' }).metadata();
  const warped = await warpToReference(copyBuf, t, Wr, Hr);
  const d = await detectWatermark(warped, { editionId, key, grid });
  return { present: d.present, z: d.z, transform: t };
}
