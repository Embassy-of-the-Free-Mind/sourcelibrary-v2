#!/usr/bin/env node
/**
 * The notes step by hand (#1434, v2#7965): write the reader's notes for pages translated with a prompt that writes none
 * (PLAIN). The pipeline runs the same writer at the end of `cli-translate.mjs apply`; this is for a catch-up (a run that
 * stopped on quota) or a check. The writer and its rules: scripts/lib/notes-step.mjs.
 *
 *   node --env-file=.env.production.local scripts/batch/notes-step.mjs --book=ID [--apply]
 *   node --env-file=.env.production.local scripts/batch/notes-step.mjs --page-ids-file=F [--apply] [--run-id=R]
 *
 * Dry run unless --apply: the calls are made (agy, subscription) and the notes printed, nothing is written. A page that
 * already has a current notes doc, or whose translation carries its own notes, is skipped and costs no call.
 */
import { MongoClient } from 'mongodb';
import { readPageIdsFile } from '../lib/ocr-targeting.mjs';
import { runNotesStep, NOTES_STEP_SOURCE, NOTES_STEP_MODEL } from '../lib/notes-step.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const APPLY = process.argv.includes('--apply');
const BOOK = arg('book');
const FILE = arg('page-ids-file');
if (!BOOK === !FILE) { console.error('usage: notes-step.mjs --book=ID | --page-ids-file=F [--apply] [--run-id=R] [--model=M]'); process.exit(2); }
const runId = arg('run-id') || `notes-step-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}`;

const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
await client.connect();
const db = client.db('bookstore');
try {
  const ids = FILE ? readPageIdsFile(FILE) : (await db.collection('pages').find({ book_id: BOOK }, { projection: { _id: 0, id: 1 } }).toArray()).map((p) => p.id);
  console.log(`${NOTES_STEP_SOURCE} on ${ids.length} page id(s), model ${arg('model') || NOTES_STEP_MODEL}, run ${runId}${APPLY ? '' : ' (dry run)'}`);
  const t = await runNotesStep(db, ids, { runId, apply: APPLY, model: arg('model') || NOTES_STEP_MODEL });
  console.log(JSON.stringify(t));
  process.exitCode = t.stopped ? 3 : 0;
} finally {
  await client.close();
}
