#!/usr/bin/env node
// PRIOR ART: scripts/maintenance/repair-pharar-author-2026-09-24.mjs — a one-book metadata correction across books,
// books_catalog and revalidate; it fixes named values, it does not undo a lane run from its audit rows.
// scripts/maintenance/restore-withheld-translation.mjs — the undo for withheld page text, not catalogue fields.
// Nothing in scripts/maintenance or scripts/audit undoes a catalogue-agy-lane fill (git grep "catalogue-agy").
/**
 * revert-catalogue-fill — undo a tier-2 catalogue-agy-lane fill (method `summary-batch`) on a list of books (#1729).
 *
 * For each book whose `ai_metadata` was written by the lane inside the run window:
 *   - categories, description, display_title go back to the `previous` value in that book's `audit_log` row
 *     (action book_metadata_updated, source ai_enrichment, same timestamp as ai_metadata.enriched_at). A previous
 *     value of null is an $unset. A field that no longer holds the lane's value (a person edited it since) is LEFT
 *     and reported.
 *   - subject_keywords and the field_provenance entries are not in the audit row (the lane overwrites them), so they
 *     come back from the pre-fill snapshot in sweep_log (catalogue-held-ids-1729.mjs --snapshot). With no snapshot
 *     row, subject_keywords is left and reported; a field_provenance entry the run wrote is removed.
 *   - ai_metadata: the content fields (description, display_title, categories, subject_keywords, changes) are
 *     removed, because the book page and /api/oai serve ai_metadata.description. A stub stays with enriched_at,
 *     model, method and reverted_at/reverted_by: enriched_at is what keeps catalogue-agy-lane (both tiers, both
 *     filters) from taking the book again and writing the same answer. The model's answers are still in the
 *     audit_log and sweep_log rows. To let the lane retry a book later, $unset its ai_metadata.
 *   - updated_at = now (so the incremental books_catalog sync copies it), pipeline_next re-stamped, one sweep_log
 *     row per book (sweep `revert-catalogue-fill`).
 * A fill with fields outside {categories, description, display_title} in its audit row (tier 3 writes language,
 * author, year) is refused: this script undoes tier 2 only.
 *
 *   node --env-file=.env.production.local scripts/maintenance/revert-catalogue-fill.mjs
 *        --books-file ids.txt | --book <id> | --snapshot-books   --since <ISO> [--until <ISO>]   [--apply] [--sync]
 *   --snapshot-books takes every book that has a pre-fill-snapshot row in sweep_log (sweep catalogue-held-1729).
 * Dry run by default. --sync then runs the incremental books_catalog sync (scripts/workers/sync-books-catalog.mjs)
 * under the cron's own lock, so the mirror the book page reads first is refreshed now, not at the next :45.
 *   … --reopen --books-file ids.txt [--apply]   removes the stub so the lane may fill those books again.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { recordSweepAction } from '../lib/sweep-log.mjs';
import { stampNextStep } from '../lib/pipeline-next-step.mjs';

export const SWEEP = 'revert-catalogue-fill';
export const AUDIT_FIELDS = Object.freeze(['categories', 'description', 'display_title']);
export const PROVENANCE_FIELDS = Object.freeze(['categories', 'description', 'display_title', 'subject_keywords']);
const STUB_KEYS = ['enriched_at', 'model', 'enrichment_method', 'confidence', 'pages_checked'];
const SNAPSHOT_SWEEP = 'catalogue-held-1729';

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const t = (d) => (d instanceof Date ? d.getTime() : new Date(d).getTime());
/** A whole-second --until (`date -u +%FT%TZ`) means the end of that second: a fill at 14:08:24.056 is inside 14:08:24Z. */
export const untilMs = (u) => t(u) + (typeof u === 'string' && !/\.\d+/.test(u) ? 999 : 0);

/**
 * The update that undoes one book's fill. Pure.
 * @returns {{ skip: string } | { set: object, unset: object, restored: string[], left: string[] }}
 */
export function planRevert(book, audit, snapshot, { since, until, now = new Date() }) {
  const ai = book?.ai_metadata;
  if (!ai?.enriched_at) return { skip: 'no ai_metadata.enriched_at' };
  if (ai.reverted_at) return { skip: 'already reverted' };
  if (ai.enrichment_method !== 'summary-batch' || !String(ai.model || '').startsWith('agy:')) return { skip: `not a tier-2 lane fill (${ai.enrichment_method}, ${ai.model})` };
  const at = t(ai.enriched_at);
  if (at < t(since) || (until && at > untilMs(until))) return { skip: 'filled outside the run window' };
  const changes = audit ? audit.metadata?.changes ?? [] : [];
  if (audit && t(audit.created_at) !== at) return { skip: 'audit row does not match ai_metadata.enriched_at' };
  if ((ai.changes ?? []).length && !audit) return { skip: 'no audit_log row for a fill that changed fields' };
  const foreign = changes.map((c) => c.field).filter((f) => !AUDIT_FIELDS.includes(f));
  if (foreign.length) return { skip: `audit row changes fields this script does not undo: ${foreign.join(',')}` };

  const set = {}, unset = {}, restored = [], left = [];
  const snapFields = snapshot?.fields ?? null, snapProv = snapshot?.field_provenance ?? null;
  for (const c of changes) {
    if (!same(book[c.field], c.new_value)) { left.push(`${c.field} (edited since the fill)`); continue; }
    let prev = c.previous;
    // categories: the audit row writes [] for "none"; the snapshot says whether the field was absent.
    if (c.field === 'categories' && Array.isArray(prev) && prev.length === 0 && snapFields && snapFields.categories == null) prev = null;
    if (prev == null) unset[c.field] = ''; else set[c.field] = prev;
    restored.push(c.field);
  }

  const prov = book.field_provenance ?? {};
  const runWrote = (k) => prov[k]?.source === 'ai_enrichment' && t(prov[k].date) === at;
  if (runWrote('subject_keywords')) {
    if (!same(book.subject_keywords, ai.subject_keywords)) left.push('subject_keywords (edited since the fill)');
    else if (!snapFields) left.push('subject_keywords (no pre-fill snapshot)');
    else { if (snapFields.subject_keywords == null) unset.subject_keywords = ''; else set.subject_keywords = snapFields.subject_keywords; restored.push('subject_keywords'); }
  }
  for (const k of PROVENANCE_FIELDS) {
    if (!runWrote(k)) continue;
    if (left.some((l) => l.startsWith(`${k} `))) continue; // the field stays, so its provenance stays
    const before = snapProv?.[k];
    if (before) set[`field_provenance.${k}`] = before; else unset[`field_provenance.${k}`] = '';
  }

  const stub = Object.fromEntries(STUB_KEYS.filter((k) => ai[k] !== undefined).map((k) => [k, ai[k]]));
  set.ai_metadata = { ...stub, reverted_at: now, reverted_by: SWEEP, reverted_fields: restored };
  set.updated_at = now;
  return { set, unset, restored, left };
}

const argOf = (args, name, d = null) => {
  const i = args.indexOf(`--${name}`);
  if (i >= 0 && args[i + 1] && !args[i + 1].startsWith('--')) return args[i + 1];
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  return eq ? eq.slice(name.length + 3) : d;
};

async function main(args) {
  const apply = args.includes('--apply');
  const one = argOf(args, 'book');
  const file = argOf(args, 'books-file');
  let ids = one ? [one] : file ? fs.readFileSync(file, 'utf8').split(/\s+/).filter(Boolean) : null;
  if (!ids && args.includes('--snapshot-books')) {
    // The books this job snapshotted before filling (2,240 on 2026-12-03): a list that outlives the job's scratch.
    const c = new MongoClient(process.env.MONGODB_URI);
    await c.connect();
    try { ids = await c.db('bookstore').collection('sweep_log').distinct('book_id', { sweep: SNAPSHOT_SWEEP, action: 'pre-fill-snapshot' }); } finally { await c.close(); }
    console.log(`[REVERT] ${ids.length} books from the ${SNAPSHOT_SWEEP} pre-fill snapshot rows`);
  }
  if (args.includes('--reopen')) return reopen(ids, apply);
  const since = argOf(args, 'since');
  const until = argOf(args, 'until');
  if (!ids?.length || !since || isNaN(t(since)) || (until && isNaN(t(until)))) throw new Error('usage: --books-file f | --book id | --snapshot-books, --since <ISO> [--until <ISO>] [--apply] [--sync]');

  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const db = client.db('bookstore');
  const tally = { reverted: 0, skipped: 0, partial: 0 };
  const now = new Date();
  try {
    // Reads go in chunks (three per-book queries ran at ~27 books/min: 80+ minutes for a 2,240-book undo).
    const CHUNK = 200;
    for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const books = new Map((await db.collection('books').find({ id: { $in: chunk } }, { projection: { id: 1, title: 1, categories: 1, description: 1, display_title: 1, subject_keywords: 1, field_provenance: 1, ai_metadata: 1 } }).toArray()).map((b) => [b.id, b]));
    const audits = new Map();
    for (const a of await db.collection('audit_log').find({ book_id: { $in: chunk }, action: 'book_metadata_updated', 'metadata.source': 'ai_enrichment' }).toArray()) {
      audits.set(`${a.book_id}|${new Date(a.created_at).getTime()}`, a);
    }
    const snaps = new Map();
    for (const s of await db.collection('sweep_log').find({ sweep: SNAPSHOT_SWEEP, action: 'pre-fill-snapshot', book_id: { $in: chunk } }).sort({ timestamp: 1, _id: 1 }).toArray()) {
      snaps.set(s.book_id, s); // ascending, so the latest row wins
    }
    for (const id of chunk) {
      const book = books.get(id);
      if (!book) { console.log(`  ${id} not found`); tally.skipped++; continue; }
      const enrichedAt = book.ai_metadata?.enriched_at;
      const audit = enrichedAt ? audits.get(`${id}|${new Date(enrichedAt).getTime()}`) ?? null : null;
      const snap = snaps.get(id);
      const plan = planRevert(book, audit, snap?.detail ?? null, { since, until, now });
      if (plan.skip) { console.log(`  ${id} skip: ${plan.skip}`); tally.skipped++; continue; }
      console.log(`  ${id} ${apply ? 'revert' : 'would revert'} ${plan.restored.join(',') || '(no fields)'}${plan.left.length ? `; left: ${plan.left.join('; ')}` : ''}`);
      if (plan.left.length) tally.partial++;
      if (!apply) { tally.reverted++; continue; }
      // updated_at at write time, not script start: the incremental books_catalog sync looks back 10 min from its own
      // start, so a long apply stamped with one early `now` could fall behind a cron sync and miss the mirror.
      const upd = { $set: { ...plan.set, updated_at: new Date() } };
      if (Object.keys(plan.unset).length) upd.$unset = plan.unset;
      // Each restored field must still hold the value read above, so an edit made after this chunk was read is not
      // overwritten (it fails the filter and is reported, like any book that changed under us).
      const guard = Object.fromEntries(plan.restored.map((f) => [f, book[f] ?? null]));
      const r = await db.collection('books').updateOne({ id, 'ai_metadata.enriched_at': enrichedAt, 'ai_metadata.reverted_at': { $exists: false }, ...guard }, upd);
      if (r.modifiedCount !== 1) { console.log(`  ${id} changed under us: not reverted`); tally.skipped++; continue; }
      await stampNextStep(db, { id });
      await recordSweepAction(db, { sweep: SWEEP, book_id: id, action: 'reverted', detail: { since, until: until ?? null, restored: plan.restored, left: plan.left, enriched_at: enrichedAt, snapshot: !!snap } });
      tally.reverted++;
    }
    }
  } finally {
    await client.close();
  }
  console.log(`[REVERT] ${apply ? '' : 'dry run: '}${tally.reverted} reverted (${tally.partial} with fields left), ${tally.skipped} skipped`);

  if (apply && args.includes('--sync') && tally.reverted) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    console.log('[REVERT] refreshing books_catalog (incremental sync under the cron lock)');
    execFileSync('flock', ['-w', '1800', '/tmp/sl-books-catalog-sync.lock', process.execPath, path.join(root, 'scripts/workers/sync-books-catalog.mjs')], { stdio: 'inherit', cwd: root, env: process.env });
  }
  return tally;
}

/**
 * --reopen: let catalogue-agy-lane take reverted books again. Removes the ai_metadata stub this script left, only on
 * books it reverted (reverted_by matches). Without this the lane's write, guarded on enriched_at being absent,
 * matches nothing.
 */
async function reopen(ids, apply) {
  if (!ids?.length) throw new Error('usage: --reopen --books-file f | --book id [--apply]');
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const db = client.db('bookstore');
  let n = 0;
  try {
    for (const id of ids) {
      const filter = { id, 'ai_metadata.reverted_by': SWEEP };
      if (!apply) { if (await db.collection('books').countDocuments(filter)) { n++; console.log(`  ${id} would reopen`); } continue; }
      const r = await db.collection('books').updateOne(filter, { $unset: { ai_metadata: '' }, $set: { updated_at: new Date() } });
      if (r.modifiedCount !== 1) { console.log(`  ${id} not reverted by this script: left`); continue; }
      await stampNextStep(db, { id });
      await recordSweepAction(db, { sweep: SWEEP, book_id: id, action: 'reopened', detail: { note: 'ai_metadata stub removed so the catalogue lane may take the book again' } });
      n++;
    }
  } finally {
    await client.close();
  }
  console.log(`[REVERT] ${apply ? '' : 'dry run: '}${n} reopened`);
  return { reopened: n };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
}
