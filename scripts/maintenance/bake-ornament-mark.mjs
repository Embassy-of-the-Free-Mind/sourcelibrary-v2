#!/usr/bin/env node
/**
 * PRIOR ART: scripts/maintenance/bake-provenance-mark.mjs — bakes the page-scan mark into stored
 * display copies; this bakes the ornament mark (scripts/lib/ornament-mark.mjs) into one static asset.
 *
 * Writes src/assets/ornaments/sl-ornament-1.png: the house headpiece (Vesalius 1555 woodcut, from
 * scripts/articles/article-epub/ornaments/headpiece.png) with the library-wide mark `sl-ornament-1`
 * in its ink, under PROVENANCE_SECRET_KEY, on an opaque cream plate with a margin (HOUSE_ORNAMENT):
 * transparent, it all but vanished in e-readers' dark themes. The EPUB and PDF title pages embed that file as is, so no
 * download renders anything and no secret is needed at runtime (#2235). Rerun only if the ornament,
 * the id or the key changes; it then reads its own output back and refuses to write a file that
 * does not carry the mark.
 *
 *   node --env-file=.env.production.local scripts/maintenance/bake-ornament-mark.mjs
 */
import fs from 'fs';
import { loadOrnamentMask, renderOrnament, detectOrnament, HOUSE_ORNAMENT } from '../lib/ornament-mark.mjs';

const { source, id, pad } = HOUSE_ORNAMENT;
const OUT = 'src/assets/ornaments/sl-ornament-1.png';

const key = process.env.PROVENANCE_SECRET_KEY;
if (!key) { console.error('PROVENANCE_SECRET_KEY is not set'); process.exit(1); }
const mask = await loadOrnamentMask(source, 1, { pad });
const png = await renderOrnament(mask, { id, key, opaque: true });
const back = await detectOrnament(png, mask, { id, key });
if (!back.present) { console.error(`read-back failed: z=${back.z}; nothing written`); process.exit(1); }
fs.writeFileSync(OUT, png);
console.log(`wrote ${OUT}: ${mask.W}x${mask.H}, ${png.length} bytes, read back z=${back.z}`);
