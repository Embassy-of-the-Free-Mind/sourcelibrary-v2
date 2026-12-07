// PRIOR ART: scripts/eval/route-judge-6740/results/agy-example-1032/bin/crops.mjs (#1032) — six fixed crops resized to
// 2000 px for the JUDGE; this cuts a COLS x ROWS grid at full resolution with a set overlap, for the READER (#1039).
// scripts/eval/flash-reread-5924/crop.mjs crops one region around a flagged word, not a grid.
//
// Eval only (#1039): cut a page image into a COLS x ROWS grid of overlapping tiles at the scan's own resolution (no
// resize: the point is that agy sees each part bigger than it sees the whole leaf). Tiles are numbered row by row
// from the top, left to right within a row: t01 is the top left, t<COLS> the top right.
import { createRequire } from 'node:module';
import path from 'node:path';
const require = createRequire(import.meta.url);
const sharp = require('sharp');

/** The tile boxes: each tile spans 1 / (n - (n-1) * overlap) of the side, so neighbours share `overlap` of a tile. */
export function tileBoxes(width, height, cols, rows, overlap = 0.1) {
  const tw = Math.ceil(width / (cols - (cols - 1) * overlap)), th = Math.ceil(height / (rows - (rows - 1) * overlap));
  const boxes = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const left = cols === 1 ? 0 : Math.round(c * (width - tw) / (cols - 1));
    const top = rows === 1 ? 0 : Math.round(r * (height - th) / (rows - 1));
    boxes.push({ name: `t${String(r * cols + c + 1).padStart(2, '0')}.jpg`, row: r + 1, col: c + 1, left, top, width: Math.min(tw, width - left), height: Math.min(th, height - top) });
  }
  return boxes;
}

/** Write the tiles of `buf` into `dir`; returns the boxes with their file names. */
export async function writeTiles(buf, dir, { cols = 3, rows = 4, overlap = 0.1, quality = 90 } = {}) {
  const { width, height } = await sharp(buf).metadata();
  const boxes = tileBoxes(width, height, cols, rows, overlap);
  for (const b of boxes) await sharp(buf).extract({ left: b.left, top: b.top, width: b.width, height: b.height }).jpeg({ quality }).toFile(path.join(dir, b.name));
  return { width, height, boxes };
}

/** How the grid is described to the model (Z1 and the Z2 stitch use the same words). */
export const gridWords = (cols, rows) => `the page cut into ${rows} rows of ${cols} parts, numbered row by row from the top and left to right within a row (t01 is the top left, t${String(cols).padStart(2, '0')} the top right, t${String(cols * rows).padStart(2, '0')} the bottom right); neighbouring parts overlap by about a tenth, so a word cut at the edge of one part is whole in the next`;
