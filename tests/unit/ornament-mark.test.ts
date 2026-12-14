/**
 * The printer's ornament mark (#2235): informed detection against the clean render.
 * Marked copies must read through what reposting does; unmarked copies and the wrong id must not.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import sharp from 'sharp';
import fs from 'fs';
import { ornamentEpubPackage, ORNAMENT_FILE } from '../../src/lib/printers-ornament';
import { generateTypstSource } from '../../scripts/lib/scholarly-typst.mjs';
import { loadOrnamentMask, renderOrnament, detectOrnament } from '../../scripts/lib/ornament-mark.mjs';

const KEY = 'test-key';
const ID = 'sl-ornament-1';
const PNG = 'scripts/articles/article-epub/ornaments/headpiece.png';
type Mask = Awaited<ReturnType<typeof loadOrnamentMask>>;
let mask: Mask, marked: Buffer, clean: Buffer;

beforeAll(async () => {
  mask = await loadOrnamentMask(PNG, 1);
  [marked, clean] = await Promise.all([renderOrnament(mask, { id: ID, key: KEY }), renderOrnament(mask)]);
});

const edits: Record<string, (b: Buffer) => Promise<Buffer>> = {
  'as shipped': async (b) => b,
  'flattened on white, JPEG q60': (b) => sharp(b).flatten({ background: '#ffffff' }).jpeg({ quality: 60 }).toBuffer(),
  'greyscale, JPEG q80': (b) => sharp(b).flatten({ background: '#ffffff' }).greyscale().jpeg({ quality: 80 }).toBuffer(),
  'half size, JPEG q80': (b) => sharp(b).resize(Math.round(mask.W / 2)).flatten({ background: '#f4f4f4' }).jpeg({ quality: 80 }).toBuffer(),
};

describe('ornament mark', () => {
  it.each(Object.keys(edits))('a marked copy reads: %s', async (name) => {
    const d = await detectOrnament(await edits[name](marked), mask, { id: ID, key: KEY });
    expect(d.present).toBe(true);
  });
  it.each(Object.keys(edits))('an unmarked copy does not: %s', async (name) => {
    const d = await detectOrnament(await edits[name](clean), mask, { id: ID, key: KEY });
    expect(d.present).toBe(false);
  });
  it('the wrong id or key does not read', async () => {
    expect((await detectOrnament(marked, mask, { id: 'sl-ornament-2', key: KEY })).present).toBe(false);
    expect((await detectOrnament(marked, mask, { id: ID, key: 'other-key' })).present).toBe(false);
  });
  it('the mark is invisible: ink moves by at most 3 levels, paper not at all', async () => {
    const [a, b] = await Promise.all([sharp(marked).raw().toBuffer(), sharp(clean).raw().toBuffer()]);
    let max = 0;
    for (let i = 0; i < a.length; i++) {
      if (i % 4 === 3) expect(a[i]).toBe(b[i]); // alpha (where the paper shows) untouched
      else max = Math.max(max, Math.abs(a[i] - b[i]));
    }
    expect(max).toBeLessThanOrEqual(3);
  });
});

describe('ornament in hand-zipped EPUBs and the scholarly PDF (#2235)', () => {
  it('the EPUB package is the baked asset, with a manifest line and an img that point at the same file', () => {
    const o = ornamentEpubPackage()!;
    expect(o.buffer.equals(fs.readFileSync(ORNAMENT_FILE))).toBe(true);
    expect(o.manifestItem).toContain(`href="${o.href}"`);
    expect(o.manifestItem).toContain('media-type="image/png"');
    expect(o.html).toContain(`src="${o.href}"`);
  });
  it('the scholarly imprint page sets the ornament only when given the file', () => {
    const book = { id: 'b', title: 'T', author: 'A', language: 'Latin', pages_count: 1 };
    const pages = [{ page_number: 1, translation: { data: 'Some text here.' } }];
    expect(generateTypstSource(book, pages, { printerOrnamentFile: 'printer-ornament.png' })).toContain('image("printer-ornament.png"');
    expect(generateTypstSource(book, pages, {})).not.toContain('printer-ornament');
  });
});
