#!/usr/bin/env node
// v3#1397 part A: the pictures Haiku categorizes while the meter is read. Visible pictures NOT from the OCR read
// (detection_source != ocr_tag), with stored text, best gallery_quality first, so the files cover the pictures readers
// see most. Writes a JSON array of picture ids; reads only.
// PRIOR ART: scripts/maintenance/derive-picture-topics.mjs draw (the 300-picture check sample, OCR-read rows only:
//   it cannot reach these rows, which is why this list exists).
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/haiku-uses-1397/draw-pictures.mjs --out=FILE [--n=80000]
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const g = c.db('bookstore').collection('gallery_images');
const q = { detection_source: { $ne: 'ocr_tag' }, book_visible: true, description: { $type: 'string', $ne: '' } };
const ids = (await g.find(q, { projection: { _id: 0, id: 1 } }).sort({ gallery_quality: -1 }).limit(Number(arg('n', 80000))).toArray()).map((r) => r.id);
fs.writeFileSync(arg('out'), JSON.stringify(ids));
console.log(`${ids.length} picture ids -> ${arg('out')}`);
await c.close();
