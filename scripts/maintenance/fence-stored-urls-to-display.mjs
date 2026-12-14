#!/usr/bin/env node
/**
 * Stored master URLs in reader-facing documents -> their display copies (#1464, the master fence).
 * DRY RUN BY DEFAULT: it reads Mongo and the public image host and writes nothing but --out.
 *
 * PRIOR ART: scripts/audit/master-fence-coverage.ts `stored` mode (the measurement: which fields hold a fenced URL;
 * it does not write). scripts/maintenance/repoint-image-display-to-cdn.mjs (a host swap on one field of `books`).
 * The mapping rule is scripts/lib/master-to-display.mjs, shared with the repo-file codemod
 * scripts/maintenance/fence-urls-to-display.mjs.
 *
 *   node --env-file=.env.production.local scripts/maintenance/fence-stored-urls-to-display.mjs [--out DIR] [--collections a,b]
 *   ... --apply --confirm <N> --backup <file.jsonl>      # NOT part of the plan until Derek says yes
 *
 * WHAT IT TOUCHES. Only string values that are exactly a master URL (archived/ or books/<id>/pages/) on
 * images.sourcelibrary.org, in the reader-facing collections below. A URL whose display copy does not answer
 * 200 image/* is left alone and listed. uploads/ and archive/ have no display copy (they are cover/collection uploads);
 * they are listed as "no display copy" and are NOT rewritten, because the replacement is a proxy URL, a different
 * decision from a file swap. `pages/...-full.jpg` is the later fence and is out of scope here.
 *
 * APPLY SAFETY (all three or it refuses): --confirm must equal the number of values the dry run would change;
 * --backup writes every old value (collection, _id, path, old, new) BEFORE the first update; each update filters on
 * the old value ({_id, <path>: old}), so a value someone changed since the read is skipped, never overwritten.
 * Undo = run `--restore <file.jsonl>`, which sets each path back to `old` where it still equals `new`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { HOST, resolveDisplayUrl, pool } from '../lib/master-to-display.mjs';

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(k); return i > -1 ? argv[i + 1] : d; };
const APPLY = argv.includes('--apply');
const OUT = arg('--out', path.join(process.env.JOB_SCRATCH || '/tmp', 'fence-stored'));
// Same list as master-fence-coverage.ts `stored`; those without a fenced URL simply report 0.
const COLLS = (arg('--collections') || 'collections,system_config,cover_concepts,kdp_publications,curation_drafts,gallery_collections,reading_rooms,tenants,embassy_rooms,social_posts,social_config,user_lists,highlights,book_highlights,shortlink_redirects,email_sends,authors,research_notebooks').split(',');
const MASTER = /^https:\/\/images\.sourcelibrary\.org\/(archived|books)\/[^\s"'<>)\\?]+$/;
const OTHER_FENCED = /^https:\/\/images\.sourcelibrary\.org\/(uploads|archive)\//;

/** Every string in a document with its Mongo dotted path (array indexes included: `featured_images.3.image_url`). */
function* strings(v, p = '') {
  if (typeof v === 'string') yield [p, v];
  else if (Array.isArray(v)) for (let i = 0; i < v.length; i++) yield* strings(v[i], p ? `${p}.${i}` : String(i));
  else if (v && typeof v === 'object' && !v._bsontype && !(v instanceof Date)) for (const [k, x] of Object.entries(v)) yield* strings(x, p ? `${p}.${k}` : k);
}

if (argv.includes('--restore')) {
  const file = arg('--restore');
  const client = new MongoClient(process.env.MONGODB_URI, { appName: 'fence-stored-restore-1464' });
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'bookstore');
  let n = 0, skipped = 0;
  for (const line of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
    const r = JSON.parse(line);
    const _id = r.oid ? new (await import('mongodb')).ObjectId(r.oid) : r._id;
    const res = await db.collection(r.coll).updateOne({ _id, [r.path]: r.new }, { $set: { [r.path]: r.old } });
    res.modifiedCount ? n++ : skipped++;
  }
  console.log(`restored ${n}, skipped ${skipped} (value no longer equal to the one written)`);
  await client.close();
  process.exit(0);
}

const client = new MongoClient(process.env.MONGODB_URI, { appName: 'fence-stored-urls-1464', ...(APPLY ? {} : { readPreference: 'secondaryPreferred' }) });
await client.connect();
const db = client.db(process.env.MONGODB_DB || 'bookstore');

const hits = []; // { coll, _id, oid, doc, path, old }
const noRule = [];
for (const name of COLLS) {
  let docs = 0;
  for await (const d of db.collection(name).find({}).batchSize(500)) {
    docs++;
    for (const [p, s] of strings(d)) {
      if (MASTER.test(s)) hits.push({ coll: name, _id: d._id, oid: d._id?.toHexString?.(), doc: String(d.slug ?? d.id ?? d.key ?? d._id), path: p, old: s });
      else if (OTHER_FENCED.test(s)) noRule.push({ coll: name, doc: String(d.slug ?? d.id ?? d._id), path: p, url: s });
    }
  }
  console.error(`${name}: ${docs} docs`);
}
await client.close().catch(() => {});

const cache = new Map();
const distinct = [...new Set(hits.map((h) => h.old))];
const repl = new Map();
await pool(distinct, 12, async (u) => { const r = await resolveDisplayUrl(u, {}, cache); if (r) repl.set(u, r); });
const changes = hits.filter((h) => repl.has(h.old)).map((h) => ({ ...h, new: repl.get(h.old) }));
const unresolved = hits.filter((h) => !repl.has(h.old));

const shape = (p) => p.replace(/\.\d+(?=\.|$)/g, '[]');
const tally = {};
for (const h of hits) { const k = `${h.coll} | ${shape(h.path)} | ${h.old.match(/org\/(\w+)\//)[1]}`; const t = (tally[k] ||= { refs: 0, urls: new Set(), changed: 0 }); t.refs++; t.urls.add(h.old); if (repl.has(h.old)) t.changed++; }
fs.mkdirSync(OUT, { recursive: true });
const report = {
  at: new Date().toISOString(), mode: APPLY ? 'apply' : 'dry-run',
  values_to_change: changes.length, distinct_urls: distinct.length, distinct_with_display_copy: repl.size,
  unresolved_values: unresolved.length, uploads_or_archive_not_rewritten: noRule.length,
  by_field: Object.entries(tally).map(([k, t]) => ({ field: k, refs: t.refs, distinct: t.urls.size, changed: t.changed })).sort((a, b) => b.refs - a.refs),
  unresolved: unresolved.slice(0, 50).map(({ coll, doc, path: p, old }) => ({ coll, doc, path: p, old })),
  no_rule: noRule,
  sample: changes.slice(0, 12).map(({ coll, doc, path: p, old, new: n }) => ({ coll, doc, path: p, before: old, after: n })),
};
fs.writeFileSync(path.join(OUT, 'plan.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify({ values_to_change: report.values_to_change, distinct_urls: report.distinct_urls, with_display_copy: report.distinct_with_display_copy, unresolved_values: report.unresolved_values, uploads_or_archive_not_rewritten: report.uploads_or_archive_not_rewritten, plan: path.join(OUT, 'plan.json') }, null, 1));

if (APPLY) {
  const confirm = parseInt(arg('--confirm', ''), 10); const backup = arg('--backup');
  if (confirm !== changes.length || !backup) { console.error(`refusing: need --confirm ${changes.length} and --backup <file.jsonl>`); process.exit(2); }
  fs.writeFileSync(backup, changes.map((c) => JSON.stringify({ coll: c.coll, oid: c.oid, _id: c.oid ? undefined : c._id, path: c.path, old: c.old, new: c.new })).join('\n') + '\n');
  const w = new MongoClient(process.env.MONGODB_URI, { appName: 'fence-stored-urls-apply-1464' }); await w.connect();
  const wdb = w.db(process.env.MONGODB_DB || 'bookstore');
  let ok = 0, skipped = 0;
  for (const c of changes) { const r = await wdb.collection(c.coll).updateOne({ _id: c._id, [c.path]: c.old }, { $set: { [c.path]: c.new } }); r.modifiedCount ? ok++ : skipped++; }
  console.log(`applied ${ok}, skipped ${skipped} (value changed since the read); backup ${backup}`);
  await w.close();
}
