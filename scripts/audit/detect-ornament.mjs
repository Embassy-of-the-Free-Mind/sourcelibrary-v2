#!/usr/bin/env node
/**
 * PRIOR ART: scripts/audit/recover-image-mark.mjs and decode-provenance.ts — they read the page-scan
 * mark and the text mark; neither knows the ornament mark (scripts/lib/ornament-mark.mjs, #2235).
 *
 * Is this our printer's ornament? Give it image files, or an .epub or .pdf: images are pulled out of
 * those (unzip; poppler's pdfimages) and each is checked against the house headpiece with id
 * sl-ornament-1. An image must be the ornament itself, not a whole page with it somewhere on it:
 * crop it first. "No" from a file that has no ornament at all proves nothing.
 *
 *   node --env-file=.env.production.local scripts/audit/detect-ornament.mjs found.epub
 *   node --env-file=.env.production.local scripts/audit/detect-ornament.mjs crop.png other.jpg
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import sharp from 'sharp';
import { loadOrnamentMask, detectOrnament, HOUSE_ORNAMENT } from '../lib/ornament-mark.mjs';

const { source: SOURCE, id: ID, pad } = HOUSE_ORNAMENT;
const key = process.env.PROVENANCE_SECRET_KEY;
if (!key) { console.error('PROVENANCE_SECRET_KEY is not set'); process.exit(1); }
const files = process.argv.slice(2);
if (!files.length) { console.error('usage: detect-ornament.mjs <image|epub|pdf>...'); process.exit(2); }

function imagesIn(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext !== '.epub' && ext !== '.pdf') return [file];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ornament-'));
  if (ext === '.epub') execFileSync('unzip', ['-q', '-o', file, '-d', dir]);
  else execFileSync('pdfimages', ['-all', file, path.join(dir, 'img')]);
  const out = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(png|jpe?g|gif|webp|tiff?)$/i.test(e.name)) out.push(p); } };
  walk(dir);
  return out;
}

const mask = await loadOrnamentMask(SOURCE, 1, { pad });
const ratio = mask.W / mask.H;
let found = 0;
for (const file of files) {
  for (const img of imagesIn(file)) {
    const m = await sharp(img).metadata().catch(() => null);
    // Only images shaped like the headpiece are worth comparing.
    if (!m?.width || Math.abs(m.width / m.height - ratio) / ratio > 0.08) continue;
    const d = await detectOrnament(fs.readFileSync(img), mask, { id: ID, key });
    if (d.present) found++;
    console.log(`${d.present ? 'OURS' : 'no  '}  z=${String(d.z).padStart(7)}  ${img}`);
  }
}
console.log(found ? `${found} marked ornament(s) found` : 'no marked ornament found');
