// PRIOR ART: none — the tile cut shared by read-zoned.mjs and judge-zoned.mjs (v3#736); scripts/eval has no tiler.
/** Whole page at 1568 px plus six overlapping tiles (3 rows x 2 columns, 8% overlap) at full size capped to 1800 px. */
import path from 'node:path';
import sharp from 'sharp';

export async function tiles(buf, dir) {
  const m = await sharp(buf).metadata();
  const files = [];
  await sharp(buf).resize({ width: m.width >= m.height ? 1568 : null, height: m.height > m.width ? 1568 : null }).jpeg({ quality: 88 }).toFile(path.join(dir, 'page.jpg'));
  files.push(['page.jpg', 'the whole page']);
  const rows = ['top', 'middle', 'bottom'], cols = ['right', 'left'];
  const ov = 0.08, th = 1 / 3;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 2; c++) {
    const y0 = Math.max(0, r * th - ov / 2), y1 = Math.min(1, (r + 1) * th + ov / 2);
    const x0 = c === 0 ? Math.max(0, 0.5 - ov / 2) : 0, x1 = c === 0 ? 1 : Math.min(1, 0.5 + ov / 2);
    // edges rounded, then the size taken from them: rounding the size on its own ran one pixel past an odd width (v3#743)
    const L = Math.round(x0 * m.width), T = Math.round(y0 * m.height);
    const ext = { left: L, top: T, width: Math.round(x1 * m.width) - L, height: Math.round(y1 * m.height) - T };
    // Belt and braces from v3#1013 (a 2750 x 383 palm leaf threw 'bad extract area'): never past the image.
    ext.width = Math.min(ext.width, m.width - ext.left); ext.height = Math.min(ext.height, m.height - ext.top);
    const name = `tile-${rows[r]}-${cols[c]}.jpg`;
    await sharp(buf).extract(ext).resize({ width: 1800, height: 1800, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 90 }).toFile(path.join(dir, name));
    files.push([name, `the ${rows[r]} third of the page, ${cols[c]} half`]);
  }
  return { files, width: m.width, height: m.height };
}

