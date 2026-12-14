#!/usr/bin/env node
// PRIOR ART: scripts/eval/recovery-matrix-8150/images.mjs — locate()/register() search offsets at one scale only; this generalises to rotation + scale + crop (recoverWatermark in scripts/lib/provenance-mark.mjs, #1464).
/**
 * Does a suspect copy carry our invisible mark, even if it was rotated, rescaled or cropped?
 *
 *   node --env-file=.env.production.local scripts/audit/recover-image-mark.mjs <copy> <reference> <bookId>
 *
 * <copy>       the suspect image (path)
 * <reference>  OUR served display image of the same page (path); the registration target
 * <bookId>     the edition id the mark is keyed to
 * Needs PROVENANCE_SECRET_KEY. Read-only: nothing is written anywhere. Exit 0 = mark found, 1 = not found.
 */
import fs from 'fs';
import { detectWatermark, recoverWatermark } from '../lib/provenance-mark.mjs';

const [copyPath, refPath, bookId] = process.argv.slice(2);
const key = process.env.PROVENANCE_SECRET_KEY;
if (!copyPath || !refPath || !bookId || !key) {
  console.error('usage: recover-image-mark.mjs <copy> <reference> <bookId>   (PROVENANCE_SECRET_KEY must be set)');
  process.exit(2);
}
const copy = fs.readFileSync(copyPath), ref = fs.readFileSync(refPath);
const direct = await detectWatermark(copy, { editionId: bookId, key });
const rec = await recoverWatermark(copy, ref, { editionId: bookId, key });
console.log(JSON.stringify({ direct_z: direct.z, recovered_z: rec.z, present: rec.present || direct.present, transform: rec.transform }, null, 2));
process.exit(rec.present || direct.present ? 0 : 1);
