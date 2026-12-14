/**
 * #1464: a deskew-sized rotation defeats the axis-aligned block grid; recoverWatermark registers the
 * copy to our served image and reads the mark back. A wrong edition id must stay at noise level.
 */
import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { markImage, detectWatermark, recoverWatermark } from '../../scripts/lib/provenance-mark.mjs';

const ID = '6aeb10c5d845fdef8a7e14ba';
const OTHER = '6a000000000000000000abcd';
const key = 'test-key';

/** Lines of text-like dark bars (random lengths) on paper, so it registers like a page. */
function textPage(width: number, height: number) {
  const raw = Buffer.alloc(width * height * 3, 238);
  let s = 4242;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) >> 8) / 0x7fffff;
  for (let y = 60; y < height - 60; y += 22) {
    let x = 70;
    while (x < width - 100) {
      const w = 8 + Math.floor(rnd() * 40);
      if (rnd() > 0.2) for (let yy = y; yy < y + 10; yy++) raw.fill(40 + Math.floor(rnd() * 40), (yy * width + x) * 3, (yy * width + Math.min(x + w, width - 70)) * 3);
      x += w + 8;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
}

describe('recoverWatermark', () => {
  it('reads the mark through a 1 degree rotation that defeats plain detection', async () => {
    const marked = await markImage(await textPage(1200, 1600), { editionId: ID, pageNumber: 2, key });
    const rotated = await sharp(marked).rotate(1, { background: '#fff' }).jpeg({ quality: 88 }).toBuffer();
    expect((await detectWatermark(rotated, { editionId: ID, key })).present).toBe(false);
    const rec = await recoverWatermark(rotated, marked, { editionId: ID, key });
    expect(rec.present).toBe(true);
    expect(rec.transform.phi).toBeCloseTo(1, 0);
    const wrong = await recoverWatermark(rotated, marked, { editionId: OTHER, key });
    expect(wrong.present).toBe(false);
  }, 60000);
});
