#!/usr/bin/env node
// Quarantined read of the open feedback queue (v3#1038). Read-only: it writes JSONL forms to a file and touches no
// feedback row. The actor (a triage session, the swarm) reads THESE forms, never the raw rows.
//
//   node --env-file=.env.production.local scripts/analytics/feedback-quarantine-read.mjs --out FILE
//        [--days N] [--ids id,id] [--channel web|mcp] [--model sonnet] [--parallel 4] [--limit N]
//
// Each line: the validated form from scripts/lib/feedback-quarantine.mjs with ids checked against Mongo, plus
// `has_email` (never the address) and `created_at`. Rows already in a form file are skipped on a re-run.
// Probe rows (feedback-test-probe.mjs) are written as category spam-or-probe without a model call.
import fs from 'node:fs';
import { ObjectId } from 'mongodb';
import { withMongo } from '../lib/mongo.mjs';
import { isTestProbe } from '../lib/feedback-test-probe.mjs';
import { readFeedbackQuarantined, validateFeedbackForm, verifyFormIds } from '../lib/feedback-quarantine.mjs';

const arg = (k) => { const i = process.argv.indexOf(k); return i > -1 ? process.argv[i + 1] : null; };
const OUT = arg('--out');
if (!OUT) { console.error('--out FILE is required'); process.exit(2); }
const DAYS = Number(arg('--days') || 0);
const IDS = (arg('--ids') || '').split(',').map((s) => s.trim()).filter(Boolean);
const CHANNEL = arg('--channel');
const MODEL = arg('--model') || 'sonnet';
const PARALLEL = Math.max(1, Math.min(8, Number(arg('--parallel') || 4)));
const LIMIT = Number(arg('--limit') || 0);

const done = new Set();
if (fs.existsSync(OUT)) {
  for (const line of fs.readFileSync(OUT, 'utf8').split('\n')) {
    try { const f = JSON.parse(line); if (f.feedback_id) done.add(f.feedback_id); } catch { /* skip */ }
  }
}

await withMongo(async (db) => {
  const q = IDS.length ? { _id: { $in: IDS.map((i) => new ObjectId(i)) } } : { addressed: { $ne: true } };
  if (DAYS) q.created_at = { $gte: new Date(Date.now() - DAYS * 864e5) };
  if (CHANNEL === 'mcp') q.channel = 'mcp';
  if (CHANNEL === 'web') q.channel = { $ne: 'mcp' };
  let rows = await db.collection('feedback').find(q, { projection: { ip: 0 } }).sort({ created_at: -1 }).toArray();
  rows = rows.filter((r) => !done.has(String(r._id)));
  if (LIMIT) rows = rows.slice(0, LIMIT);
  console.log(`${rows.length} row(s) to read (${done.size} already in ${OUT}); model ${MODEL}, ${PARALLEL} at a time`);

  let i = 0; let n = 0; let failed = 0; let flagged = 0;
  const worker = async () => {
    while (i < rows.length) {
      const row = rows[i++];
      const form = isTestProbe(row)
        ? { ...validateFeedbackForm({ category: 'spam-or-probe' }, row), read_ok: true }
        : await readFeedbackQuarantined(row, { model: MODEL });
      // One dropped Mongo connection must not end a 130-row run (2026-11-25: it did, at row 43).
      // The row is left out of the file, so a re-run reads it again.
      let checked;
      try { checked = await verifyFormIds(db, form); } catch (e) {
        console.error(`  ${row._id}: id check failed (${e.message}); left for a re-run`); failed++; continue;
      }
      checked.has_email = !!row.email;
      checked.created_at = row.created_at;
      checked.state = row.addressed ? 'addressed' : row.read ? 'read' : 'unread';
      fs.appendFileSync(OUT, JSON.stringify(checked) + '\n');
      n++; if (!checked.read_ok) failed++; if (checked.injection_suspected) flagged++;
      if (n % 10 === 0) console.log(`  ${n}/${rows.length}`);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  console.log(`wrote ${n} form(s) to ${OUT}: ${failed} read failure(s), ${flagged} flagged as possible injection`);
}, { socketTimeoutMs: 600000 });
