#!/usr/bin/env node
/**
 * Seed and promote OCR prompt v19.3 as the default (v3#433, v3#601).
 *
 * PRIOR ART: scripts/maintenance/ocr-prompt-v19-1-promote.mjs — this is that script with the version, file, hash and
 * rollback changed; the same refuse-if-the-file-drifted rule.
 *
 * Why v19.3: v19.1 plus one sentence on the <image-desc> bullet asking for box="ymin,xmin,ymax,xmax" (0-1000), so every
 * OCR read is also a picture extraction (scripts/lib/ocr-picture-boxes.mjs, the cli-ocr apply step). Derek adopted it
 * on 2026-11-20 (#433). The pre-registered text check (scripts/eval/PREREGISTRATION-ocr-v19-2-boxes.md, result in
 * scripts/eval/experiments/2026-11-20-ocr-v19-2-boxes-601.md) found the transcription not worse.
 *
 * Numbering: v19.2 is a separate candidate on v19.1 (musical-score and table page types, #7263/#8346), not promoted
 * when this was measured. v19.3 is v19.1 + the box sentence; whichever of the two lands second stacks on the other
 * by the same anchors (line 35 page types, line 52 image-desc), as a new row, measured as sent.
 *
 * Every OCR caller reads { type:'ocr', is_default:true } per call — no restart. Promote only once the apply step that
 * cuts the boxes is on the boxes that run cli-ocr apply; before that the tag carries a box nobody cuts (harmless).
 *
 * Usage:
 *   node --env-file=.env.production.local scripts/maintenance/ocr-prompt-v19-3-promote.mjs            # dry run
 *   node --env-file=.env.production.local scripts/maintenance/ocr-prompt-v19-3-promote.mjs --apply    # seed + promote
 *   node --env-file=.env.production.local scripts/maintenance/ocr-prompt-v19-3-promote.mjs --demote   # rollback to v19.1
 */
import { MongoClient } from 'mongodb';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const APPLY = process.argv.includes('--apply');
const DEMOTE = process.argv.includes('--demote');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const hash = (s) => createHash('md5').update(s).digest('hex');

const VERSION = 19.3;
const ROLLBACK_VERSION = 19.1;
const FILE = path.join(__dirname, '../../prompts/ocr/standard-ocr-v19-3-candidate.md');
const MEASURED_MD5 = '56736568c9c7b159bd2e1fdc3eacd50b'; // the file the eval sent (PREREGISTRATION-ocr-v19-2-boxes.md)

const content = readFileSync(FILE, 'utf8');
if (hash(content) !== MEASURED_MD5) {
  throw new Error(`${FILE} md5 ${hash(content)} != measured ${MEASURED_MD5}: the file changed after the eval; re-measure before promoting`);
}

const c = new MongoClient(process.env.MONGODB_URI);
await c.connect();
const col = c.db('bookstore').collection('prompts');

/** One default per type (unique index uniq_default_per_type): demote the old, then promote the new. */
async function makeDefault(row) {
  await col.updateMany({ type: 'ocr', is_default: true, _id: { $ne: row._id } }, { $set: { is_default: false } });
  await col.updateOne({ _id: row._id }, { $set: { is_default: true } });
  const now = await col.findOne({ type: 'ocr', is_default: true });
  console.log(`ocr: default is now v${now.version} (${now._id}, hash ${now.content_hash})`);
}

try {
  if (DEMOTE) {
    const row = await col.findOne({ type: 'ocr', version: ROLLBACK_VERSION });
    if (!row) throw new Error(`ocr v${ROLLBACK_VERSION} not found`);
    await makeDefault(row);
  } else {
    const current = await col.findOne({ type: 'ocr', is_default: true });
    console.log(`ocr: current default v${current?.version} (${current?._id})`);
    let row = await col.findOne({ type: 'ocr', version: VERSION });
    if (row && row.content_hash !== MEASURED_MD5) throw new Error(`existing ocr v${VERSION} row has hash ${row.content_hash}; refusing to promote it`);
    if (!APPLY) {
      console.log(`(dry run) would ${row ? 'reuse' : 'insert'} ocr v${VERSION} (${content.length} chars) and make it the default — pass --apply`);
    } else {
      if (!row) {
        const base = await col.findOne({ type: 'ocr', version: ROLLBACK_VERSION });
        const doc = {
          name: base?.name ?? 'Standard OCR', type: 'ocr', version: VERSION, is_default: false,
          content, content_hash: MEASURED_MD5, created_at: new Date().toISOString(),
          notes: 'v19.3 from prompts/ocr/standard-ocr-v19-3-candidate.md, measured as-is (v3#433, v3#601): v19.1 + box="ymin,xmin,ymax,xmax" on <image-desc>. Rollback: --demote restores v19.1.',
        };
        const { insertedId } = await col.insertOne(doc);
        row = { ...doc, _id: insertedId };
        console.log(`inserted ocr v${VERSION} ${insertedId}`);
      }
      await makeDefault(row);
    }
  }
} finally {
  await c.close();
}
